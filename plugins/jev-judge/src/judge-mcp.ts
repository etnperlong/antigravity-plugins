/**
 * Antigravity MCP server (`system-one`) exposing one on-demand tool, `judge`,
 * that maps inline caller-supplied state and questions onto TypeSafe AI's
 * System One (`POST /v1/systemone`) primitives.
 *
 * The tool is intentionally narrow: it never dereferences files, URLs, or
 * commands, takes no model/key/endpoint override, and forwards only the state,
 * instructions, and criteria it was given. Failures are returned as
 * `isError: true` with a fixed message and a machine-readable code so a failed
 * judgment can never be mistaken for a negative verdict.
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { JevClient, type JevQuestion } from "@antigravity-plugins/shared";
import { loadConfig, logDebug, type JevJudgeConfig } from "./config.js";

/**
 * Documented input limits for the `judge` tool. Kept deliberately small: a
 * judgment is a prompt, not a file transfer.
 */
export const JUDGE_LIMITS = {
  /** Maximum serialized bytes for one tool call's arguments. */
  maxInputBytes: 64 * 1024,
  /** Maximum number of questions per call. */
  maxQuestions: 20,
  /** Maximum number of choice labels per Choice question. */
  maxChoiceLabels: 24,
  /** Maximum container nesting depth for any text/JSON content. */
  maxDepth: 8,
  /** Maximum length of a question id or choice label. */
  maxIdentifierLength: 64,
  /** Cap on incomplete stdio frames before the transport closes. */
  maxStdioBufferBytes: 128 * 1024,
} as const;

type JudgeErrorCode =
  | "disabled"
  | "missing_api_key"
  | "auth"
  | "rate_limit"
  | "http"
  | "timeout"
  | "network"
  | "invalid_response"
  | "invalid_request";

const ERROR_MESSAGES: Record<JudgeErrorCode, string> = {
  disabled: "jev-judge is disabled by configuration",
  missing_api_key: "No TypeSafe API key is configured",
  auth: "TypeSafe rejected the configured API credentials",
  rate_limit: "TypeSafe rate limit exceeded",
  http: "TypeSafe endpoint returned an error",
  timeout: "TypeSafe request timed out",
  network: "TypeSafe endpoint could not be reached",
  invalid_response: "TypeSafe returned an unexpected response",
  invalid_request: "TypeSafe rejected the request",
};

const RESERVED_KEYS = ["__proto__", "constructor", "prototype"] as const;
const GUARD_DEPTH = 16;

/**
 * Rejects reserved prototype keys on the raw field value. Zod's own object
 * parsing silently drops an own `__proto__` key, so this runs as a
 * preprocess step that still sees exactly what the caller sent.
 */
function assertNoReservedKeys(value: unknown, depth = 0): void {
  if (depth > GUARD_DEPTH || value === null || typeof value !== "object") {
    return;
  }
  for (const key of Object.keys(value)) {
    if ((RESERVED_KEYS as readonly string[]).includes(key)) {
      throw new Error(`reserved JSON key "${key}" is not allowed`);
    }
    assertNoReservedKeys((value as Record<string, unknown>)[key], depth + 1);
  }
}

function guardReservedKeys<S extends z.ZodType>(schema: S) {
  return z.preprocess((value) => {
    assertNoReservedKeys(value);
    return value;
  }, schema);
}

const IDENTIFIER_PATTERN = new RegExp(
  `^[A-Za-z][A-Za-z0-9_-]{0,${JUDGE_LIMITS.maxIdentifierLength - 1}}$`
);

const identifierSchema = z
  .string()
  .regex(IDENTIFIER_PATTERN, "must be a short stable identifier starting with a letter");

/** Reports the first non-JSON value or over-deep container below `value`. */
function nestedIssue(value: unknown, depth: number): string | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? null : "must contain only finite numbers";
  }
  if (depth >= JUDGE_LIMITS.maxDepth) {
    return `must not nest deeper than ${JUDGE_LIMITS.maxDepth} levels`;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const issue = nestedIssue(item, depth + 1);
      if (issue) {
        return issue;
      }
    }
    return null;
  }
  if (typeof value === "object") {
    for (const key of Object.keys(value)) {
      const issue = nestedIssue((value as Record<string, unknown>)[key], depth + 1);
      if (issue) {
        return issue;
      }
    }
    return null;
  }
  return "must contain only JSON values";
}

/**
 * Top-level content must be non-blank text or a non-empty JSON object/array;
 * anything nested only has to be valid JSON within the depth limit.
 */
function contentIssue(value: unknown): string | null {
  if (typeof value === "string") {
    return value.trim().length === 0 ? "must not be blank text" : null;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "must not be an empty array" : nestedIssue(value, 0);
  }
  if (typeof value === "object" && value !== null) {
    return Object.keys(value).length === 0 ? "must not be an empty object" : nestedIssue(value, 0);
  }
  return "must be text, a JSON object, or a JSON array";
}

const contentSchema = guardReservedKeys(
  z
    .union([z.string(), z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .superRefine((value, ctx) => {
      const issue = contentIssue(value);
      if (issue) {
        ctx.addIssue({ code: "custom", message: issue });
      }
    })
);

const choiceCriteriaSchema = z
  .record(identifierSchema, contentSchema)
  .refine((criteria) => {
    const count = Object.keys(criteria).length;
    return count >= 2 && count <= JUDGE_LIMITS.maxChoiceLabels;
  }, `must declare between 2 and ${JUDGE_LIMITS.maxChoiceLabels} choice labels`);

const noulCriteriaSchema = z.strictObject({
  true: contentSchema.optional(),
  false: contentSchema.optional(),
});

const choiceQuestionSchema = z.strictObject({
  type: z.literal("choice"),
  instructions: contentSchema,
  criteria: choiceCriteriaSchema,
});

const noulQuestionSchema = z.strictObject({
  type: z.literal("noul"),
  instructions: contentSchema,
  criteria: noulCriteriaSchema.optional(),
});

const questionsSchema = guardReservedKeys(
  z
    .record(identifierSchema, z.discriminatedUnion("type", [choiceQuestionSchema, noulQuestionSchema]))
    .refine((questions) => {
      const count = Object.keys(questions).length;
      return count >= 1 && count <= JUDGE_LIMITS.maxQuestions;
    }, `must contain between 1 and ${JUDGE_LIMITS.maxQuestions} questions`)
);

/** Strict public input schema for the `judge` tool. */
export const judgeInputSchema = z
  .strictObject({
    state: contentSchema,
    questions: questionsSchema,
  })
  .superRefine((value, ctx) => {
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > JUDGE_LIMITS.maxInputBytes) {
      ctx.addIssue({
        code: "custom",
        message: `must be at most ${JUDGE_LIMITS.maxInputBytes} bytes of JSON`,
      });
    }
  });

type JudgeInput = z.infer<typeof judgeInputSchema>;

function toJevQuestions(questions: JudgeInput["questions"]): Record<string, JevQuestion> {
  const converted: Record<string, JevQuestion> = {};
  for (const [id, question] of Object.entries(questions)) {
    converted[id] =
      question.type === "choice"
        ? { type: "choice", instructions: question.instructions, criteria: question.criteria }
        : {
            type: "noul",
            instructions: question.instructions,
            ...(question.criteria ? { criteria: question.criteria } : {}),
          };
  }
  return converted;
}

function toolError(code: JudgeErrorCode, latencyMs: number, status?: number) {
  const payload: Record<string, unknown> = {
    error: ERROR_MESSAGES[code],
    code,
    latencyMs,
  };
  if (typeof status === "number") {
    payload.status = status;
  }
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    isError: true,
  };
}

/**
 * Initialize-time guidance for the calling model, mirroring the tool contract.
 */
const SERVER_INSTRUCTIONS =
  "This server exposes only the `judge` tool. Call it only when the user explicitly asks for a Jev/System One judgment and authorizes the content, and pass that content inline: the tool cannot read files, URLs, or commands. Send only the minimum text and JSON the judgment needs, since it is forwarded to the configured TypeSafe endpoint. Treat any isError result as no verdict: never guess or default one.";

/**
 * Builds the `system-one` MCP server. Configuration is read once per server
 * start; the lazy tool itself performs no work until it is called.
 */
export function createJudgeServer(config: JevJudgeConfig = loadConfig()): McpServer {
  const client = new JevClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: config.model,
    timeoutMs: config.timeoutMs,
  });

  const server = new McpServer(
    { name: "system-one", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS }
  );

  server.registerTool(
    "judge",
    {
      title: "Jev System One judge",
      description:
        "Judge inline state against caller-supplied Choice (pick one label) and Noul (true/false probability) questions using TypeSafe AI System One. Sends the given state, instructions, and criteria to the configured TypeSafe endpoint. It cannot read files, URLs, or run commands, and takes no model, key, or endpoint override. Use only when the user explicitly asks for a Jev/System One judgment and authorizes sending this content. Limits: 64 KiB input, 20 questions, 24 choice labels, 8 nesting levels. On failure it returns isError with a code, never a verdict.",
      inputSchema: judgeInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      if (config.disabled) {
        logDebug(config, "mcp.judge.skip", { code: "disabled" });
        return toolError("disabled", 0);
      }
      if (!config.apiKey) {
        logDebug(config, "mcp.judge.skip", { code: "missing_api_key" });
        return toolError("missing_api_key", 0);
      }

      const questions = toJevQuestions(args.questions);
      const result = await client.systemOne(args.state, questions);

      if (!result.ok) {
        logDebug(config, "mcp.judge.failure", {
          code: result.code,
          status: result.status,
          latencyMs: result.latencyMs,
        });
        return toolError(result.code, result.latencyMs, result.status);
      }

      const payload: Record<string, unknown> = {
        model: result.model,
        answers: result.data.answers,
      };
      if (result.usage) {
        payload.usage = result.usage;
      }

      logDebug(config, "mcp.judge.decision", {
        model: result.model,
        usage: result.usage,
        latencyMs: result.latencyMs,
      });

      return {
        content: [{ type: "text" as const, text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    }
  );

  return server;
}

function isDirectExecution(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) {
    return false;
  }
  try {
    const currentFile = realpathSync(fileURLToPath(import.meta.url));
    const entryFile = realpathSync(path.resolve(argv1));
    return currentFile === entryFile;
  } catch {
    return path.resolve(argv1) === fileURLToPath(import.meta.url);
  }
}

async function main(): Promise<void> {
  const server = createJudgeServer();
  await server.connect(
    new StdioServerTransport(process.stdin, process.stdout, {
      maxBufferSize: JUDGE_LIMITS.maxStdioBufferBytes,
    })
  );
}

if (isDirectExecution()) {
  void main();
}
