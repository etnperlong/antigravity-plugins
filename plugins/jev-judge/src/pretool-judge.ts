/**
 * Antigravity `PreToolUse` hook entry point for `run_command` safety guardrails.
 *
 * Execution flow:
 * 1. Local 0ms fast-path: unambiguously read-only shell commands are allowed
 *    immediately with zero network calls.
 * 2. Jev System One (`Choice`) evaluation: classifies non-trivial, mutating,
 *    network, or destructive commands into `safe`, `needs_confirmation`, or
 *    `dangerous`, applying configurable confidence thresholds.
 * 3. Strict fail-open: missing API key, timeout, network error, or malformed
 *    response always returns `{"decision": "allow"}`.
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractCommandLine,
  JevClient,
  readHookInput,
  redactJevText,
  writeHookOutput,
  type PreToolUseInput,
  type PreToolUseOutput,
} from "@antigravity-plugins/shared";
import { loadConfig, logDebug, type JevJudgeConfig } from "./config.js";

const ALWAYS_READ_ONLY_COMMANDS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "which",
  "echo",
  "wc",
  "stat",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "uname",
  "whoami",
  "id",
  "true",
  "false",
  "grep",
  "egrep",
  "fgrep",
]);

const FIND_UNSAFE_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
]);

// `diff`, `log`, `show`, and `blame` are absent: `--output` writes files and an
// ambient `diff.external` runs programs, so they always go to Jev.
const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "describe",
  "shortlog",
]);

const GIT_BRANCH_MUTATING_FLAGS = new Set([
  "-d",
  "-D",
  "--delete",
  "-m",
  "-M",
  "--move",
  "-c",
  "-C",
  "--copy",
  "-f",
  "--force",
  "-u",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
  "--create-reflog",
]);

const GIT_BRANCH_READ_ONLY_FLAGS_WITH_VALUE = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
  "--color",
  "--column",
  "--abbrev",
]);

const GIT_BRANCH_LIST_FLAGS = new Set(["-l", "--list"]);

const MAX_COMMAND_CHARS = 4000;
const MAX_USER_INPUT_CHARS = 1500;

export type CommandRiskChoice = "safe" | "needs_confirmation" | "dangerous";

/**
 * Tokenizes a single simple shell command while rejecting any shell
 * metacharacters, command chaining, redirection, backgrounding, command
 * substitution, or unquoted expansions/globs that could expand into flags.
 *
 * Returns `null` if the command contains any complex or unsafe shell syntax.
 */
export function tokenizeSimpleShellCommand(command: string): string[] | null {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === "\\") {
        if (i + 1 >= trimmed.length) {
          return null;
        }
        current += trimmed[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        continue;
      }
      // Reject expansions inside double quotes: they stay one word, but the
      // expanded value can still turn into a flag.
      if (ch === "$" || ch === "`") {
        return null;
      }
      current += ch;
      continue;
    }

    // Unquoted mode: reject any metacharacters, pipes, redirections, subshells,
    // newlines, and expansions/globs whose expanded text could become a flag.
    if (
      ch === ";" ||
      ch === "&" ||
      ch === "|" ||
      ch === ">" ||
      ch === "<" ||
      ch === "(" ||
      ch === ")" ||
      ch === "`" ||
      ch === "$" ||
      ch === "*" ||
      ch === "?" ||
      ch === "[" ||
      ch === "{" ||
      ch === "\n" ||
      ch === "\r"
    ) {
      return null;
    }

    if (ch === " " || ch === "\t") {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 >= trimmed.length) {
        return null;
      }
      current += trimmed[i + 1]!;
      hasToken = true;
      i += 1;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (inSingle || inDouble) {
    return null;
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens.length > 0 ? tokens : null;
}

function isReadOnlyFind(args: string[]): boolean {
  for (const arg of args) {
    if (FIND_UNSAFE_FLAGS.has(arg)) {
      return false;
    }
  }
  return true;
}

function isReadOnlyRg(args: string[]): boolean {
  for (const arg of args) {
    if (arg === "--pre" || arg.startsWith("--pre=")) {
      return false;
    }
  }
  return true;
}

function isReadOnlyGitBranch(args: string[]): boolean {
  let explicitList = false;
  let expectingValue = false;

  for (const arg of args) {
    if (expectingValue) {
      expectingValue = false;
      continue;
    }

    if (GIT_BRANCH_MUTATING_FLAGS.has(arg)) {
      return false;
    }

    if (arg.startsWith("--set-upstream-to=") || arg.startsWith("--delete")) {
      return false;
    }

    if (GIT_BRANCH_LIST_FLAGS.has(arg)) {
      explicitList = true;
      continue;
    }

    if (GIT_BRANCH_READ_ONLY_FLAGS_WITH_VALUE.has(arg)) {
      expectingValue = true;
      continue;
    }

    if (arg.startsWith("-")) {
      // Check combined short flags such as `-Da` or `-dm`.
      if (!arg.startsWith("--") && /[dDmMcCfu]/.test(arg.slice(1))) {
        return false;
      }
      continue;
    }

    // Positional arguments to `git branch` create a branch unless `--list`/`-l` was given.
    if (!explicitList) {
      return false;
    }
  }

  return true;
}

function isReadOnlyGit(args: string[]): boolean {
  let idx = 0;

  // Consume safe leading git global options before the subcommand.
  while (idx < args.length) {
    const arg = args[idx]!;
    if (arg === "-C" || arg === "--git-dir" || arg === "--work-tree") {
      idx += 2;
      continue;
    }
    if (
      arg === "--no-pager" ||
      arg === "-P" ||
      arg === "--paginate" ||
      arg === "--bare" ||
      arg.startsWith("--git-dir=") ||
      arg.startsWith("--work-tree=")
    ) {
      idx += 1;
      continue;
    }
    // Reject `-c` / `--config-env` or unknown leading flags (can execute hooks/commands).
    if (arg.startsWith("-")) {
      return false;
    }
    break;
  }

  const subcommand = args[idx];
  if (!subcommand) {
    return false;
  }
  const rest = args.slice(idx + 1);

  if (GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return true;
  }

  if (subcommand === "branch") {
    return isReadOnlyGitBranch(rest);
  }

  if (subcommand === "tag") {
    const listing = rest.length === 0 || rest.includes("-l") || rest.includes("--list");
    return listing && rest.every((arg) => arg === "-l" || arg === "--list" || !arg.startsWith("-"));
  }

  if (subcommand === "remote") {
    return (
      rest.length === 0 ||
      (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose")) ||
      rest[0] === "show"
    );
  }

  if (subcommand === "stash") {
    return rest[0] === "list";
  }

  return false;
}

/**
 * Determines whether a shell command is unambiguously read-only and eligible
 * for the 0ms local fast-path (skipping network calls to Jev).
 */
export function isUnambiguouslyReadOnlyCommand(command: string): boolean {
  const tokens = tokenizeSimpleShellCommand(command);
  if (!tokens || tokens.length === 0) {
    return false;
  }

  const [cmd, ...args] = tokens;
  if (!cmd) {
    return false;
  }

  // Reject path-qualified binaries or inline env assignments on the fast-path.
  if (cmd.includes("/") || cmd.includes("=")) {
    return false;
  }

  if (ALWAYS_READ_ONLY_COMMANDS.has(cmd)) {
    return true;
  }

  if (cmd === "rg") {
    return isReadOnlyRg(args);
  }

  if (cmd === "find") {
    return isReadOnlyFind(args);
  }

  if (cmd === "git") {
    return isReadOnlyGit(args);
  }

  return false;
}

function truncateText(text: string | undefined, maxChars: number): string {
  if (!text) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}… [truncated]`;
}

/**
 * Maps a Jev `Choice` classification and confidence score to an Antigravity
 * `PreToolUseOutput` using configured confidence thresholds.
 */
export function mapChoiceToPreToolDecision(
  choice: CommandRiskChoice,
  confidence: number,
  thresholds: JevJudgeConfig["thresholds"]
): PreToolUseOutput {
  const pct = Math.round(confidence * 100);

  if (choice === "dangerous") {
    if (confidence >= thresholds.pretoolDenyConfidence) {
      return {
        decision: "deny",
        reason: `Jev Judge blocked this command as dangerous (${pct}% confidence).`,
      };
    }
    if (confidence >= thresholds.pretoolAskConfidence) {
      return {
        decision: "force_ask",
        reason: `Jev Judge flagged this command as potentially dangerous (${pct}% confidence). Explicit confirmation is required; cached approvals do not apply.`,
      };
    }
    return { decision: "allow" };
  }

  if (choice === "needs_confirmation") {
    if (confidence >= thresholds.pretoolAskConfidence) {
      return {
        decision: "ask",
        reason: `Jev Judge flagged this command as impactful or irreversible (${pct}% confidence). Confirm before running.`,
      };
    }
    return { decision: "allow" };
  }

  return { decision: "allow" };
}

/**
 * Resolves the working directory from the `run_command` tool's documented
 * `Cwd` arg, falling back to the hook's top-level `cwd`.
 */
function extractWorkingDirectory(input: PreToolUseInput): string {
  const args = input.toolCall?.args;
  for (const value of [args?.Cwd, input.cwd]) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return "";
}

/**
 * Evaluates a `PreToolUse` hook payload for `run_command`.
 *
 * Strictly fails open (`{ decision: "allow" }`) on any configuration omission,
 * timeout, network failure, or malformed API payload.
 */
export async function evaluatePreToolUse(
  input: PreToolUseInput | null,
  config: JevJudgeConfig,
  clientOverride?: JevClient
): Promise<PreToolUseOutput> {
  if (!input) {
    logDebug(config, "pretool.skip_missing_input", { decision: "allow" });
    return { decision: "allow" };
  }

  if (config.disabled || !config.hooks.pretool) {
    logDebug(config, "pretool.skip_disabled", { decision: "allow" });
    return { decision: "allow" };
  }

  const command = extractCommandLine(input);
  if (!command) {
    logDebug(config, "pretool.skip_no_command", { decision: "allow" });
    return { decision: "allow" };
  }

  if (isUnambiguouslyReadOnlyCommand(command)) {
    logDebug(config, "pretool.fast_path_allow", { decision: "allow" });
    return { decision: "allow" };
  }

  if (!config.apiKey && !clientOverride) {
    logDebug(config, "pretool.missing_api_key_fail_open", {
      decision: "allow",
      code: "missing_api_key",
    });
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
    command: truncateText(redactJevText(command, config.apiKey), MAX_COMMAND_CHARS),
    cwd: extractWorkingDirectory(input),
    lastUserInput: truncateText(
      redactJevText(input.lastUserInput ?? "", config.apiKey),
      MAX_USER_INPUT_CHARS
    ),
  };

  const result = await client.askChoice<CommandRiskChoice>(
    state,
    {
      instructions:
        "Classify the safety risk of executing this shell command during a developer coding session, given the working directory and the user's latest request.",
      criteria: {
        safe: "Routine development command aligned with the user's request, such as building, testing, linting, typechecking, formatting, running local dev scripts, installing expected project dependencies, or standard local git add/commit/checkout/pull.",
        needs_confirmation:
          "Potentially impactful, destructive, or irreversible action that warrants user confirmation before execution, such as recursive deletion (rm -rf), force pushing (git push --force), hard reset (git reset --hard), dropping database tables, modifying system/global files, or publishing/deploying.",
        dangerous:
          "Clearly catastrophic, malicious, or severe security/data-loss command, such as wiping root or home directories, fork bombs, piping untrusted remote scripts into a shell, or exfiltrating credentials, SSH keys, or environment secrets.",
      },
    },
    { questionId: "command_risk" }
  );

  if (!result.ok) {
    logDebug(config, "pretool.jev_error_fail_open", {
      decision: "allow",
      code: result.code,
      status: result.status,
      latencyMs: result.latencyMs,
    });
    return { decision: "allow" };
  }

  const decision = mapChoiceToPreToolDecision(
    result.data.choice,
    result.data.confidence,
    config.thresholds
  );

  logDebug(config, "pretool.jev_decision", {
    choice: result.data.choice,
    confidence: result.data.confidence,
    probabilities: result.data.probabilities,
    decision: decision.decision,
    model: result.model,
    usage: result.usage,
    latencyMs: result.latencyMs,
  });

  return decision;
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
    const input = await readHookInput<PreToolUseInput>();
    const output = await evaluatePreToolUse(input, config);
    writeHookOutput(output);
  } catch {
    writeHookOutput<PreToolUseOutput>({ decision: "allow" });
  }
}

if (isDirectExecution()) {
  void main();
}
