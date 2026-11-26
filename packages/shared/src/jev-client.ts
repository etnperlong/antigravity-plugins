/**
 * Zero-dependency fetch-based HTTP client for TypeSafe AI's System One API (`jev-latest`).
 *
 * Strictly adheres to the verified OpenAPI 3.1.0 specification at
 * `https://api.typesafe.ai/openapi.json`:
 * - Endpoint: `POST /v1/systemone`
 * - Auth: `Authorization: Bearer <TYPESAFE_API_KEY>`
 * - Primitives: `choice` and `noul`
 *
 * Every network method catches errors and returns a typed result union so
 * callers can log diagnostics and fail open without crashing.
 */

export const DEFAULT_TYPESAFE_BASE_URL = "https://api.typesafe.ai";
export const DEFAULT_JEV_MODEL = "jev-latest";
export const DEFAULT_JEV_TIMEOUT_MS = 2000;

/**
 * Structured content accepted by TypeSafe `state`, `instructions`, and `criteria`.
 */
export type JevContent = string | Record<string, unknown> | unknown[];

/**
 * Choice question primitive (`POST /v1/systemone`).
 */
export interface ChoiceQuestion<K extends string = string> {
  type: "choice";
  instructions?: JevContent | null;
  criteria: Record<K, JevContent | null>;
}

/**
 * Optional criteria definitions for a Noul question.
 */
export interface NoulCriteria {
  true?: JevContent | null;
  false?: JevContent | null;
}

/**
 * Noul (binary probability) question primitive (`POST /v1/systemone`).
 */
export interface NoulQuestion {
  type: "noul";
  instructions?: JevContent | null;
  criteria?: NoulCriteria | null;
}

/**
 * Supported System One question primitives.
 */
export type JevQuestion = ChoiceQuestion | NoulQuestion;

/**
 * Choice answer returned by `POST /v1/systemone`.
 */
export interface ChoiceAnswer<K extends string = string> {
  type: "choice";
  choice: K;
  confidence: number;
  probabilities: Record<K, number>;
}

/**
 * Noul answer returned by `POST /v1/systemone`.
 */
export interface NoulAnswer {
  type: "noul";
  noul: number;
}

/**
 * Union of supported System One answer payloads.
 */
export type JevAnswer = ChoiceAnswer | NoulAnswer;

/**
 * Request body for `POST /v1/systemone`.
 */
export interface SystemOneRequest {
  model: string;
  state: JevContent;
  questions: Record<string, JevQuestion>;
}

/**
 * Token usage metadata returned by `POST /v1/systemone`.
 */
export interface SystemOneUsage {
  input_tokens: number;
  output_tokens: number;
}

/**
 * Response body from `POST /v1/systemone`.
 */
export interface SystemOneResponse {
  model: string;
  answers: Record<string, JevAnswer>;
  usage?: SystemOneUsage;
}

/**
 * Configuration options for `JevClient`.
 */
export interface JevClientOptions {
  /** TypeSafe API key (`TYPESAFE_API_KEY`). */
  apiKey: string;
  /** Base API URL or custom gateway (defaults to `https://api.typesafe.ai`). */
  baseUrl?: string;
  /** Model name or alias (defaults to `jev-latest`). */
  model?: string;
  /** HTTP request timeout in milliseconds (defaults to `2000`). */
  timeoutMs?: number;
  /** Optional fetch implementation override for testing. */
  fetchImpl?: typeof fetch;
}

/**
 * Discriminated result returned by Jev client methods (never throws).
 */
export type JevCallResult<T> =
  | { ok: true; data: T; latencyMs: number }
  | { ok: false; error: string; status?: number; latencyMs: number };

/**
 * Resolves the full `POST /v1/systemone` URL from a base URL or custom gateway.
 *
 * Accepts:
 * - `https://api.typesafe.ai` -> `https://api.typesafe.ai/v1/systemone`
 * - `https://gateway.example.com/typesafe/` -> `https://gateway.example.com/typesafe/v1/systemone`
 * - `https://gateway.example.com/v1` -> `https://gateway.example.com/v1/systemone`
 * - `https://gateway.example.com/v1/systemone` -> unchanged
 */
export function buildSystemOneUrl(baseUrl?: string): string {
  const raw = (baseUrl && baseUrl.trim().length > 0 ? baseUrl : DEFAULT_TYPESAFE_BASE_URL).trim();
  const normalized = raw.replace(/\/+$/, "");

  if (normalized.endsWith("/v1/systemone")) {
    return normalized;
  }
  if (normalized.endsWith("/v1")) {
    return `${normalized}/systemone`;
  }
  return `${normalized}/v1/systemone`;
}

/**
 * Lightweight, fail-safe TypeSafe AI System One client using native `fetch`.
 */
export class JevClient {
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly defaultModel: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: JevClientOptions) {
    this.apiKey = options.apiKey.trim();
    this.endpointUrl = buildSystemOneUrl(options.baseUrl);
    this.defaultModel =
      options.model && options.model.trim().length > 0 ? options.model.trim() : DEFAULT_JEV_MODEL;
    this.defaultTimeoutMs =
      typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_JEV_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  /**
   * Executes a raw `POST /v1/systemone` request with timeout enforcement.
   */
  async systemOne(
    state: JevContent,
    questions: Record<string, JevQuestion>,
    overrides?: { model?: string; timeoutMs?: number }
  ): Promise<JevCallResult<SystemOneResponse>> {
    const startedAt = Date.now();

    if (!this.apiKey) {
      return { ok: false, error: "Missing TypeSafe API key", latencyMs: 0 };
    }

    const timeoutMs =
      overrides?.timeoutMs && Number.isFinite(overrides.timeoutMs) && overrides.timeoutMs > 0
        ? overrides.timeoutMs
        : this.defaultTimeoutMs;

    const payload: SystemOneRequest = {
      model: overrides?.model?.trim() || this.defaultModel,
      state,
      questions,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchImpl(this.endpointUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        return {
          ok: false,
          error: `HTTP ${response.status} ${response.statusText}`.trim(),
          status: response.status,
          latencyMs,
        };
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch (err) {
        return {
          ok: false,
          error: `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}`,
          status: response.status,
          latencyMs,
        };
      }

      if (!isValidSystemOneResponse(parsed)) {
        return {
          ok: false,
          error: "Malformed SystemOneResponse payload",
          status: response.status,
          latencyMs,
        };
      }

      return { ok: true, data: parsed, latencyMs };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, error: `Request timed out after ${timeoutMs}ms`, latencyMs };
      }
      return {
        ok: false,
        error: `Network error: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Evaluates a single `Choice` question and validates the typed response.
   */
  async askChoice<K extends string>(
    state: JevContent,
    question: {
      instructions?: JevContent | null;
      criteria: Record<K, JevContent | null>;
    },
    overrides?: { model?: string; timeoutMs?: number; questionId?: string }
  ): Promise<JevCallResult<ChoiceAnswer<K>>> {
    const questionId = overrides?.questionId ?? "decision";
    const result = await this.systemOne(
      state,
      {
        [questionId]: {
          type: "choice",
          instructions: question.instructions ?? null,
          criteria: question.criteria,
        },
      },
      overrides
    );

    if (!result.ok) {
      return result;
    }

    const answer = result.data.answers[questionId];
    if (
      !answer ||
      answer.type !== "choice" ||
      typeof answer.choice !== "string" ||
      typeof answer.confidence !== "number" ||
      !Number.isFinite(answer.confidence) ||
      typeof answer.probabilities !== "object" ||
      answer.probabilities === null
    ) {
      return {
        ok: false,
        error: `Invalid ChoiceAnswer for question "${questionId}"`,
        latencyMs: result.latencyMs,
      };
    }

    if (!(answer.choice in question.criteria)) {
      return {
        ok: false,
        error: `Choice "${answer.choice}" is not in declared criteria`,
        latencyMs: result.latencyMs,
      };
    }

    return {
      ok: true,
      data: answer as ChoiceAnswer<K>,
      latencyMs: result.latencyMs,
    };
  }

  /**
   * Evaluates a single `Noul` question and validates the probability response.
   */
  async askNoul(
    state: JevContent,
    question: {
      instructions: JevContent;
      criteria?: NoulCriteria | null;
    },
    overrides?: { model?: string; timeoutMs?: number; questionId?: string }
  ): Promise<JevCallResult<NoulAnswer>> {
    const questionId = overrides?.questionId ?? "check";
    const payloadQuestion: NoulQuestion = {
      type: "noul",
      instructions: question.instructions,
    };
    if (question.criteria) {
      payloadQuestion.criteria = question.criteria;
    }

    const result = await this.systemOne(
      state,
      { [questionId]: payloadQuestion },
      overrides
    );

    if (!result.ok) {
      return result;
    }

    const answer = result.data.answers[questionId];
    if (
      !answer ||
      answer.type !== "noul" ||
      typeof answer.noul !== "number" ||
      !Number.isFinite(answer.noul) ||
      answer.noul < 0 ||
      answer.noul > 1
    ) {
      return {
        ok: false,
        error: `Invalid NoulAnswer for question "${questionId}"`,
        latencyMs: result.latencyMs,
      };
    }

    return {
      ok: true,
      data: answer,
      latencyMs: result.latencyMs,
    };
  }
}

function isValidSystemOneResponse(value: unknown): value is SystemOneResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.model === "string" &&
    typeof obj.answers === "object" &&
    obj.answers !== null &&
    !Array.isArray(obj.answers)
  );
}
