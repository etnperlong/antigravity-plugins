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
 * callers can log diagnostics and fail open without crashing. Outbound state,
 * instructions, and criteria are best-effort redacted for recognizable
 * credentials, and redirects are refused so neither the payload nor the API
 * key can leave the explicitly configured endpoint.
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
 * Stable failure classification for diagnostics; safe to log.
 */
export type JevErrorCode =
  | "missing_api_key"
  | "auth"
  | "rate_limit"
  | "http"
  | "timeout"
  | "network"
  | "invalid_response"
  | "invalid_request";

interface JevFailure {
  ok: false;
  error: string;
  code: JevErrorCode;
  status?: number;
  latencyMs: number;
}

/**
 * Discriminated result returned by Jev client methods (never throws).
 */
export type JevCallResult<T> =
  | { ok: true; data: T; model: string; usage?: SystemOneUsage; latencyMs: number }
  | JevFailure;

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

const REDACTED = "[REDACTED]";

const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
const AUTH_QUERY_RE =
  /([?&](?:(?:x-)?api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|key|secret|password|passwd|sig|signature|auth)=)[^&#\s"'<>]+/gi;
// Shell flags: `--token=value` and `--token value` alike.
const CLI_SECRET_RE =
  /(^|[\s;&|])((?:--?)[a-z0-9-]*(?:api[_-]?key|apikey|token|secret|password|passwd|pwd|private[_-]?key|client[_-]?secret)(?:=|\s+))("[^"\n]*"|'[^'\n]*'|[^\s,;&|'"\x60()<>]+)/gi;
// AWS/TYPESAFE-style prefixed environment names (prefix must contain a separator).
const ENV_SECRET_RE =
  /\b([a-z0-9]+(?:[_-][a-z0-9]+)*[_-](?:api[_-]?key|apikey|access[_-]?key(?:_id)?|secret[_-]?access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|session[_-]?token|token|secret|password|passwd|pwd))\s*[:=]\s*("[^"\n]*"|'[^'\n]*'|[^\s,;&|'"\x60()<>]{6,})/gi;
// Unquoted values need 6+ characters so ordinary prose like "key: value" survives.
const ASSIGNMENT_RE =
  /\b((?:x-)?api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|private[_-]?key|session[_-]?key|key)\b\s*[:=]\s*("[^"\n]*"|'[^'\n]*'|[^\s,;&|'"\x60()<>]{6,})/gi;
const KNOWN_TOKEN_RES: RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b[sr]k_live_[0-9A-Za-z]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];
const SENSITIVE_KEY_RE =
  /^(?:x-)?api[_-]?key$|^apikey$|^authorization$|^auth$|^access[_-]?token$|^refresh[_-]?token$|^auth[_-]?token$|^token$|^secret$|^client[_-]?secret$|^password$|^passwd$|^pwd$|^private[_-]?key$|^credentials?$|^session[_-]?key$|^cookie$|^set-cookie$/i;

/**
 * Best-effort redaction of recognizable credentials in free text and JSON-like
 * values: the exact configured key (any non-empty length), Authorization
 * schemes, PEM private keys, URL credentials and auth query parameters, shell
 * flags (`--token value`), prefixed environment names (`AWS_SECRET_ACCESS_KEY`),
 * secret assignments, and a small set of standard token formats.
 *
 * Ordinary content is preserved. Object keys that themselves contain a
 * credential are masked, never forwarded. Structural IDs and labels must be
 * rejected when this changes them, never passed through redacted.
 */
export function redactJevText(text: string, apiKey?: string): string {
  if (text.length === 0) {
    return text;
  }
  let out = text;
  const key = apiKey?.trim();
  if (key) {
    out = out.split(key).join(REDACTED);
  }
  out = out.replace(PRIVATE_KEY_RE, REDACTED);
  out = out.replace(AUTH_SCHEME_RE, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  out = out.replace(URL_CREDENTIALS_RE, (_match, prefix: string) => `${prefix}${REDACTED}@`);
  out = out.replace(AUTH_QUERY_RE, (_match, name: string) => `${name}${REDACTED}`);
  out = out.replace(CLI_SECRET_RE, (_match, lead: string, flag: string) => `${lead}${flag}${REDACTED}`);
  out = out.replace(ENV_SECRET_RE, (_match, name: string) => `${name}=${REDACTED}`);
  out = out.replace(ASSIGNMENT_RE, (_match, name: string) => `${name}=${REDACTED}`);
  for (const pattern of KNOWN_TOKEN_RES) {
    out = out.replace(pattern, REDACTED);
  }
  return out;
}

/** Recursively redacts state/instructions/criteria, replacing sensitive-keyed values whole. */
function redactJevValue(value: unknown, apiKey: string, stack: WeakSet<object>, depth: number): unknown {
  if (typeof value === "string") {
    return redactJevText(value, apiKey);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (depth >= 12 || stack.has(value)) {
    return REDACTED;
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactJevValue(item, apiKey, stack, depth + 1));
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([name, item]) => {
        const safeName = redactJevText(name, apiKey);
        return [
          safeName === name ? name : REDACTED,
          SENSITIVE_KEY_RE.test(name) ? REDACTED : redactJevValue(item, apiKey, stack, depth + 1),
        ] as const;
      })
    );
  } finally {
    stack.delete(value);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structural IDs/labels are never rewritten: anything redaction would alter is
 * rejected instead of producing mismatched result keys.
 */
function isSafeStructuralKey(key: string, apiKey: string): boolean {
  return (
    key.length > 0 &&
    key.length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(key) &&
    redactJevText(key, apiKey) === key
  );
}

const SAFE_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function prepareQuestion(question: JevQuestion, apiKey: string): JevQuestion | null {
  if (!isPlainRecord(question)) {
    return null;
  }

  if (question.type === "choice") {
    const criteria = question.criteria;
    if (!isPlainRecord(criteria) || Object.keys(criteria).length === 0) {
      return null;
    }
    const prepared: Array<[string, JevContent | null]> = [];
    for (const [label, value] of Object.entries(criteria)) {
      if (!isSafeStructuralKey(label, apiKey)) {
        return null;
      }
      prepared.push([
        label,
        value == null ? null : (redactJevValue(value, apiKey, new WeakSet(), 0) as JevContent),
      ]);
    }
    return {
      type: "choice",
      instructions:
        question.instructions == null
          ? null
          : (redactJevValue(question.instructions, apiKey, new WeakSet(), 0) as JevContent),
      criteria: Object.fromEntries(prepared),
    };
  }

  if (question.type === "noul") {
    const prepared: NoulQuestion = { type: "noul" };
    if (question.instructions != null) {
      prepared.instructions = redactJevValue(question.instructions, apiKey, new WeakSet(), 0) as JevContent;
    }
    if (question.criteria != null) {
      if (!isPlainRecord(question.criteria)) {
        return null;
      }
      const criteria: NoulCriteria = {};
      for (const [key, value] of Object.entries(question.criteria)) {
        if (key !== "true" && key !== "false") {
          return null;
        }
        criteria[key as "true" | "false"] =
          value == null ? null : (redactJevValue(value, apiKey, new WeakSet(), 0) as JevContent);
      }
      prepared.criteria = criteria;
    }
    return prepared;
  }

  return null;
}

function prepareQuestions(
  questions: Record<string, JevQuestion>,
  apiKey: string
): Record<string, JevQuestion> | null {
  const prepared: Array<[string, JevQuestion]> = [];
  for (const [id, question] of Object.entries(questions)) {
    if (!isSafeStructuralKey(id, apiKey)) {
      return null;
    }
    const result = prepareQuestion(question, apiKey);
    if (!result) {
      return null;
    }
    prepared.push([id, result]);
  }
  return prepared.length === 0 ? null : Object.fromEntries(prepared);
}

/** Projects one provider answer to its typed fields, rejecting anything malformed. */
function projectAnswer(question: JevQuestion, value: unknown): JevAnswer | null {
  if (!isPlainRecord(value) || value.type !== question.type) {
    return null;
  }

  if (question.type === "choice") {
    const criteria = question.criteria as Record<string, unknown>;
    const choice = value.choice;
    const confidence = value.confidence;
    const probabilities = value.probabilities;
    if (
      typeof choice !== "string" ||
      !Object.hasOwn(criteria, choice) ||
      !isProbability(confidence) ||
      !isPlainRecord(probabilities)
    ) {
      return null;
    }
    const labels = Object.keys(criteria);
    if (Object.keys(probabilities).length !== labels.length) {
      return null;
    }
    const projected: Array<[string, number]> = [];
    for (const label of labels) {
      const probability = Object.hasOwn(probabilities, label) ? probabilities[label] : undefined;
      if (!isProbability(probability)) {
        return null;
      }
      projected.push([label, probability]);
    }
    return {
      type: "choice",
      choice,
      confidence,
      probabilities: Object.fromEntries(projected),
    };
  }

  const noul = value.noul;
  if (!isProbability(noul)) {
    return null;
  }
  return { type: "noul", noul };
}

function parseUsage(value: unknown): SystemOneUsage | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainRecord(value)) {
    return null;
  }
  const inputTokens = value.input_tokens;
  const outputTokens = value.output_tokens;
  if (!isNonNegativeInteger(inputTokens) || !isNonNegativeInteger(outputTokens)) {
    return null;
  }
  return { input_tokens: inputTokens, output_tokens: outputTokens };
}

function parseSystemOneResponse(
  value: unknown,
  questions: Record<string, JevQuestion>,
  apiKey: string
): SystemOneResponse | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const model = value.model;
  // A URL would leak an endpoint into logged metadata; credential-shaped text
  // (including the configured key) must not be echoed either.
  if (
    typeof model !== "string" ||
    model.includes("://") ||
    !SAFE_MODEL_ID_RE.test(model) ||
    redactJevText(model, apiKey) !== model
  ) {
    return null;
  }
  const rawAnswers = value.answers;
  if (!isPlainRecord(rawAnswers)) {
    return null;
  }
  const answers: Array<[string, JevAnswer]> = [];
  for (const id of Object.keys(questions)) {
    const question = questions[id];
    if (!question || !Object.hasOwn(rawAnswers, id)) {
      return null;
    }
    const answer = projectAnswer(question, rawAnswers[id]);
    if (!answer) {
      return null;
    }
    answers.push([id, answer]);
  }
  const usage = parseUsage(value.usage);
  if (usage === null) {
    return null;
  }
  return { model, answers: Object.fromEntries(answers), ...(usage ? { usage } : {}) };
}

const FAILURE_MESSAGES: Record<JevErrorCode, string> = {
  missing_api_key: "TypeSafe API key is not configured",
  auth: "TypeSafe rejected the API credentials",
  rate_limit: "TypeSafe rate limit exceeded",
  http: "TypeSafe request failed",
  timeout: "TypeSafe request timed out",
  network: "TypeSafe network request failed",
  invalid_response: "TypeSafe returned an invalid response",
  invalid_request: "TypeSafe rejected the request as invalid",
};

function jevFailure(code: JevErrorCode, status?: number): JevFailure {
  const message = FAILURE_MESSAGES[code];
  return {
    ok: false,
    error: status === undefined ? message : `${message} (HTTP ${status})`,
    code,
    ...(status === undefined ? {} : { status }),
    latencyMs: 0,
  };
}

function errorCodeForStatus(status: number): JevErrorCode {
  if (status === 401 || status === 403) {
    return "auth";
  }
  if (status === 429) {
    return "rate_limit";
  }
  if (status === 400 || status === 422) {
    return "invalid_request";
  }
  return "http";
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
   *
   * Validates and projects every requested answer, so `data` only ever holds
   * typed fields from known question IDs. `latencyMs` covers the request, body
   * parsing, and timer cleanup.
   */
  async systemOne(
    state: JevContent,
    questions: Record<string, JevQuestion>,
    overrides?: { model?: string; timeoutMs?: number }
  ): Promise<JevCallResult<SystemOneResponse>> {
    const startedAt = Date.now();

    if (!this.apiKey) {
      return { ...jevFailure("missing_api_key"), latencyMs: 0 };
    }

    const preparedQuestions = prepareQuestions(questions, this.apiKey);
    if (!preparedQuestions) {
      return { ...jevFailure("invalid_request"), latencyMs: Date.now() - startedAt };
    }

    const timeoutMs =
      overrides?.timeoutMs && Number.isFinite(overrides.timeoutMs) && overrides.timeoutMs > 0
        ? overrides.timeoutMs
        : this.defaultTimeoutMs;

    const payload: SystemOneRequest = {
      model: overrides?.model?.trim() || this.defaultModel,
      state: redactJevValue(state, this.apiKey, new WeakSet(), 0) as JevContent,
      questions: preparedQuestions,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let result: JevCallResult<SystemOneResponse> = jevFailure("network");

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
        // Refuse redirects: following one would forward the payload and bearer key to another host.
        redirect: "error",
      });

      if (!response.ok) {
        result = jevFailure(errorCodeForStatus(response.status), response.status);
      } else {
        let parsed: unknown;
        let parseError: unknown;
        try {
          parsed = await response.json();
        } catch (err) {
          parseError = err;
        }
        if (parseError instanceof Error && parseError.name === "AbortError") {
          result = {
            ok: false,
            error: `TypeSafe request timed out after ${timeoutMs}ms`,
            code: "timeout",
            latencyMs: 0,
          };
        } else {
          const data = parseSystemOneResponse(parsed, preparedQuestions, this.apiKey);
          result = data
            ? {
              ok: true,
              data,
              model: data.model,
              ...(data.usage ? { usage: data.usage } : {}),
              latencyMs: 0,
            }
            : jevFailure("invalid_response");
        }
      }
    } catch (err) {
      result =
        err instanceof Error && err.name === "AbortError"
          ? {
            ok: false,
            error: `TypeSafe request timed out after ${timeoutMs}ms`,
            code: "timeout",
            latencyMs: 0,
          }
          : jevFailure("network");
    } finally {
      clearTimeout(timer);
    }

    const latencyMs = Date.now() - startedAt;
    return result.ok
      ? {
        ok: true,
        data: result.data,
        model: result.model,
        ...(result.usage ? { usage: result.usage } : {}),
        latencyMs,
      }
      : {
        ok: false,
        error: result.error,
        code: result.code,
        ...(result.status === undefined ? {} : { status: result.status }),
        latencyMs,
      };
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
    if (!answer || answer.type !== "choice") {
      return { ...jevFailure("invalid_response"), latencyMs: result.latencyMs };
    }

    return {
      ok: true,
      data: answer as ChoiceAnswer<K>,
      model: result.model,
      ...(result.usage ? { usage: result.usage } : {}),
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
    if (!answer || answer.type !== "noul") {
      return { ...jevFailure("invalid_response"), latencyMs: result.latencyMs };
    }

    return {
      ok: true,
      data: answer,
      model: result.model,
      ...(result.usage ? { usage: result.usage } : {}),
      latencyMs: result.latencyMs,
    };
  }
}
