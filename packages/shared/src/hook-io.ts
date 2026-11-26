/**
 * Antigravity CLI hook stdin/stdout JSON contract helpers.
 *
 * All hook payloads use camelCase keys (protojson encoding).
 * Helpers in this module are strictly fail-safe: malformed or empty stdin
 * yields `null` instead of throwing so hooks can reliably fail open.
 */

import type { Readable, Writable } from "node:stream";

/**
 * Common metadata fields present on every Antigravity hook stdin payload.
 */
export interface CommonHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  lastUserInput?: string;
  hookEventName?: string;
  cwd?: string;
}

/**
 * Tool invocation descriptor included in PreToolUse and PostToolUse payloads.
 */
export interface ToolCallPayload {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}

/**
 * Stdin payload for Antigravity `PreToolUse` hooks.
 */
export interface PreToolUseInput extends CommonHookInput {
  toolCall?: ToolCallPayload;
  stepIdx?: number;
}

/**
 * Supported decision values for `PreToolUse` hook stdout.
 */
export type PreToolUseDecision = "allow" | "ask" | "deny" | "force_ask";

/**
 * Stdout payload for Antigravity `PreToolUse` hooks.
 */
export interface PreToolUseOutput {
  decision: PreToolUseDecision;
  reason?: string;
  permissionOverrides?: string[];
  overwrite?: Record<string, unknown>;
}

/**
 * Stdin payload for Antigravity `Stop` hooks.
 */
export interface StopInput extends CommonHookInput {
  executionNum?: number;
  terminationReason?: string;
  error?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
}

/**
 * Supported decision values for `Stop` hook stdout.
 */
export type StopDecision = "allow" | "continue";

/**
 * Stdout payload for Antigravity `Stop` hooks.
 */
export interface StopOutput {
  decision: StopDecision;
  reason?: string;
}

/**
 * Reads and parses a JSON hook payload from a readable stream (defaults to `process.stdin`).
 *
 * Returns `null` if the stream is empty, unreadable, or contains invalid JSON.
 */
export async function readHookInput<T extends object>(
  stream: Readable = process.stdin
): Promise<T | null> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (raw.length === 0) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

/**
 * Writes a JSON hook response object to a writable stream (defaults to `process.stdout`).
 */
export function writeHookOutput<T extends object>(
  output: T,
  stream: Writable = process.stdout
): void {
  stream.write(`${JSON.stringify(output)}\n`);
}

/**
 * Extracts the shell command string from a `PreToolUse` payload for `run_command`.
 *
 * Checks `CommandLine` first (official Antigravity tool arg), then falls back
 * to `commandLine` and `command` for compatibility.
 */
export function extractCommandLine(input: PreToolUseInput): string | null {
  const args = input.toolCall?.args;
  if (!args || typeof args !== "object") {
    return null;
  }

  for (const key of ["CommandLine", "commandLine", "command"] as const) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}
