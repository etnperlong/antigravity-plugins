/**
 * Antigravity `Stop` hook entry point for premature-stop detection.
 *
 * Execution flow:
 * 1. Local 0ms fast-path: immediately allow stop when:
 *    - `continuationActive === true` (CRITICAL: prevents infinite loops)
 *    - `terminationReason !== "NO_TOOL_CALL"`
 *    - `fullyIdle === false`
 *    - Latest turn in `transcriptPath` was pure Q&A with no file edits or
 *      command executions.
 * 2. Bounded transcript tail read (last 64 KB / 80 lines) to extract the last
 *    user prompt, recent tool outcomes/errors, and final assistant response.
 * 3. Jev System One (`Noul`) evaluation asking whether the agent stopped
 *    prematurely; only returns `"continue"` when `noul` meets or exceeds the
 *    configured high-confidence threshold (default 0.80).
 * 4. Strict fail-open on any error or missing API key.
 */

import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  JevClient,
  readHookInput,
  writeHookOutput,
  type StopInput,
  type StopOutput,
} from "@antigravity-plugins/shared";
import { loadConfig, logDebug, type JevJudgeConfig } from "./config.js";

const DEFAULT_TAIL_MAX_BYTES = 65_536;
const DEFAULT_TAIL_MAX_LINES = 80;
const MAX_FIELD_CHARS = 2000;
const MAX_TOOL_SUMMARY_ITEMS = 12;

export const PREMATURE_STOP_REASON =
  "Jev Judge detected unfinished work or unresolved errors. Verify all requested changes and checks are complete before stopping.";

/**
 * Tool names considered coding actions (file edits or command executions).
 */
const ACTION_TOOL_NAMES = new Set([
  "run_command",
  "edit_file",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "delete_file",
  "apply_patch",
  "create_file",
  "patch_file",
  "bash",
  "shell",
]);

/**
 * Parsed summary of the latest conversation turn extracted from the transcript tail.
 */
export interface LatestTurnSummary {
  userPrompt: string;
  hasCodingActions: boolean;
  toolActivities: string[];
  finalAssistantResponse: string;
}

/**
 * Reads only the trailing bytes of a transcript JSONL file so large
 * conversations stay fast and bounded in memory.
 */
export function readTranscriptTailLines(
  transcriptPath: string,
  maxBytes: number = DEFAULT_TAIL_MAX_BYTES,
  maxLines: number = DEFAULT_TAIL_MAX_LINES
): string[] {
  let fd: number | null = null;
  try {
    const stat = statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) {
      return [];
    }

    const bytesToRead = Math.min(stat.size, maxBytes);
    const startOffset = stat.size - bytesToRead;
    const buffer = Buffer.alloc(bytesToRead);

    fd = openSync(transcriptPath, "r");
    const bytesRead = readSync(fd, buffer, 0, bytesToRead, startOffset);
    let text = buffer.subarray(0, bytesRead).toString("utf8");

    // If we started mid-file, discard the potentially truncated first line.
    if (startOffset > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline === -1) {
        return [];
      }
      text = text.slice(firstNewline + 1);
    }

    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    return lines.length > maxLines ? lines.slice(-maxLines) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function isActionToolName(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/^cortex_step_type_/, "");
  if (ACTION_TOOL_NAMES.has(normalized)) {
    return true;
  }
  return (
    normalized.includes("write") ||
    normalized.includes("edit") ||
    normalized.includes("patch") ||
    normalized.includes("command")
  );
}

function extractTextContent(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (typeof item === "object" && item !== null && "text" in item) {
          const text = (item as Record<string, unknown>).text;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}… [truncated]`;
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== "object") {
    return "";
  }
  const record = args as Record<string, unknown>;
  const cmd = record.CommandLine ?? record.commandLine ?? record.command;
  if (typeof cmd === "string") {
    return `cmd=${truncateText(cmd, 160)}`;
  }
  const filePath = record.Path ?? record.TargetFile ?? record.path;
  if (typeof filePath === "string") {
    return `path=${truncateText(filePath, 160)}`;
  }
  return "";
}

/**
 * Extracts the latest turn (from the most recent user message onward) from
 * transcript JSONL lines. Supports both Antigravity's native transcript format
 * (`USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC`) and role-based JSONL formats.
 */
export function extractLatestTurnFromLines(
  lines: string[],
  fallbackLastUserInput?: string
): LatestTurnSummary {
  const parsedEntries: Record<string, unknown>[] = [];
  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        parsedEntries.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Skip malformed JSONL lines.
    }
  }

  // Locate the start of the latest user turn.
  let turnStartIdx = 0;
  let userPrompt = fallbackLastUserInput?.trim() ?? "";

  for (let i = parsedEntries.length - 1; i >= 0; i -= 1) {
    const entry = parsedEntries[i]!;
    const entryType = typeof entry.type === "string" ? entry.type.toUpperCase() : "";
    const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";

    if (entryType === "USER_INPUT" || role === "user") {
      turnStartIdx = i;
      const content = extractTextContent(entry.content ?? entry.text ?? entry.message).trim();
      if (content.length > 0) {
        userPrompt = content;
      }
      break;
    }
  }

  const latestTurnEntries = parsedEntries.slice(turnStartIdx);
  let hasCodingActions = false;
  const toolActivities: string[] = [];
  let finalAssistantResponse = "";

  for (const entry of latestTurnEntries) {
    const entryType = typeof entry.type === "string" ? entry.type.toUpperCase() : "";
    const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";

    // Check explicit tool_calls / toolCalls arrays (Antigravity PLANNER_RESPONSE or OpenAI-like).
    const rawToolCalls = entry.tool_calls ?? entry.toolCalls;
    if (Array.isArray(rawToolCalls)) {
      for (const tc of rawToolCalls) {
        if (typeof tc !== "object" || tc === null) {
          continue;
        }
        const tcObj = tc as Record<string, unknown>;
        const name =
          typeof tcObj.name === "string"
            ? tcObj.name
            : typeof (tcObj.function as Record<string, unknown> | undefined)?.name === "string"
              ? String((tcObj.function as Record<string, unknown>).name)
              : "";
        if (!name) {
          continue;
        }
        if (isActionToolName(name)) {
          hasCodingActions = true;
        }
        const argSummary = summarizeArgs(tcObj.args ?? tcObj.arguments);
        toolActivities.push(argSummary ? `${name}(${argSummary})` : name);
      }
    }

    // Check standalone tool step entries (e.g. RUN_COMMAND, EDIT_FILE, WRITE_FILE, or role: "tool").
    if (
      entryType &&
      entryType !== "USER_INPUT" &&
      entryType !== "SYSTEM_MESSAGE" &&
      entryType !== "PLANNER_RESPONSE"
    ) {
      const toolName =
        typeof entry.toolName === "string"
          ? entry.toolName
          : typeof entry.tool_name === "string"
            ? entry.tool_name
            : entryType !== "GENERIC"
              ? entryType
              : "";

      if (toolName && isActionToolName(toolName)) {
        hasCodingActions = true;
      }

      const content = extractTextContent(entry.content ?? entry.output ?? entry.result);
      const errorText = typeof entry.error === "string" ? entry.error : "";
      if (
        errorText.length > 0 ||
        /exited with code [1-9]|exit status [1-9]|FAIL|Error:|SyntaxError|TypeError/i.test(content)
      ) {
        const snippet = truncateText(errorText || content, 300);
        toolActivities.push(`result(${toolName || "tool"}): ${snippet}`);
      } else if (toolName) {
        toolActivities.push(`result(${toolName}): ok`);
      }
    } else if (role === "tool") {
      const toolName = typeof entry.name === "string" ? entry.name : "tool";
      if (isActionToolName(toolName)) {
        hasCodingActions = true;
      }
      const content = extractTextContent(entry.content ?? entry.output);
      if (content) {
        toolActivities.push(`result(${toolName}): ${truncateText(content, 240)}`);
      }
    }

    // Capture the latest assistant/model visible text response.
    if (entryType === "PLANNER_RESPONSE" || role === "assistant") {
      const text = extractTextContent(
        entry.response ?? entry.content ?? entry.text ?? entry.message
      ).trim();
      if (text.length > 0) {
        finalAssistantResponse = text;
      }
    }
  }

  return {
    userPrompt: truncateText(userPrompt, MAX_FIELD_CHARS),
    hasCodingActions,
    toolActivities: toolActivities.slice(-MAX_TOOL_SUMMARY_ITEMS),
    finalAssistantResponse: truncateText(finalAssistantResponse, MAX_FIELD_CHARS),
  };
}

/**
 * Evaluates a `Stop` hook payload to detect premature stops with unfinished
 * work or unresolved errors.
 *
 * Strictly fails open (`{ decision: "allow" }`) on fast-path exclusions,
 * loop-prevention checks, missing API key, timeouts, or API errors.
 */
export async function evaluateStop(
  input: StopInput | null,
  config: JevJudgeConfig,
  clientOverride?: JevClient
): Promise<StopOutput> {
  if (!input || config.disabled || !config.hooks.stop) {
    return { decision: "allow" };
  }

  // CRITICAL: prevent infinite continuation loops.
  if (input.continuationActive === true) {
    logDebug(config, "stop.skip_continuation_active");
    return { decision: "allow" };
  }

  if (input.terminationReason !== "NO_TOOL_CALL") {
    logDebug(config, "stop.skip_termination_reason", {
      terminationReason: input.terminationReason,
    });
    return { decision: "allow" };
  }

  if (input.fullyIdle === false) {
    logDebug(config, "stop.skip_not_fully_idle");
    return { decision: "allow" };
  }

  if (!input.transcriptPath) {
    logDebug(config, "stop.skip_no_transcript_path");
    return { decision: "allow" };
  }

  const tailLines = readTranscriptTailLines(input.transcriptPath);
  if (tailLines.length === 0) {
    logDebug(config, "stop.skip_empty_transcript", {
      transcriptPath: input.transcriptPath,
    });
    return { decision: "allow" };
  }

  const turn = extractLatestTurnFromLines(tailLines, input.lastUserInput);
  if (!turn.hasCodingActions) {
    logDebug(config, "stop.fast_path_pure_qa");
    return { decision: "allow" };
  }

  if (!config.apiKey && !clientOverride) {
    logDebug(config, "stop.missing_api_key_fail_open");
    return { decision: "allow" };
  }

  const client =
    clientOverride ??
    new JevClient({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      timeoutMs: config.timeoutMs,
    });

  const state = {
    lastUserInput: turn.userPrompt || truncateText(input.lastUserInput ?? "", MAX_FIELD_CHARS),
    recentTools: turn.toolActivities,
    finalAssistantResponse: turn.finalAssistantResponse,
  };

  const result = await client.askNoul(
    state,
    {
      instructions:
        "Did the coding agent stop prematurely—leaving explicitly requested work unfinished, giving up after a fixable error, or only describing changes without applying them?",
      criteria: {
        true: "The agent left requested tasks incomplete, stopped after a fixable build/test/command failure without resolving it, or only described edits/checks it should perform instead of applying them.",
        false:
          "The agent completed the requested work, legitimately paused to ask a clarifying question on an ambiguous requirement, or hit an external blocker it cannot resolve on its own.",
      },
    },
    { questionId: "stopped_prematurely" }
  );

  if (!result.ok) {
    logDebug(config, "stop.jev_error_fail_open", {
      error: result.error,
      status: result.status,
      latencyMs: result.latencyMs,
    });
    return { decision: "allow" };
  }

  const shouldContinue = result.data.noul >= config.thresholds.stopContinueProbability;

  logDebug(config, "stop.jev_decision", {
    noul: result.data.noul,
    threshold: config.thresholds.stopContinueProbability,
    decision: shouldContinue ? "continue" : "allow",
    latencyMs: result.latencyMs,
  });

  if (shouldContinue) {
    return {
      decision: "continue",
      reason: PREMATURE_STOP_REASON,
    };
  }

  return { decision: "allow" };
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
  try {
    const config = loadConfig();
    const input = await readHookInput<StopInput>();
    const output = await evaluateStop(input, config);
    writeHookOutput(output);
  } catch {
    writeHookOutput<StopOutput>({ decision: "allow" });
  }
}

if (isDirectExecution()) {
  void main();
}
