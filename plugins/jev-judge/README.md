# Jev Judge (`jev-judge`)

A fast, zero-dependency Google Antigravity CLI plugin powered by [TypeSafe AI](https://docs.typesafe.ai)'s **`jev-latest`** System One decision model.

`jev-judge` adds two low-latency lifecycle hooks to your Antigravity sessions:

1. **`PreToolUse` (`run_command` Smart Guardrail)**: Evaluates non-trivial shell commands using Jev's `Choice` primitive (`safe` / `needs_confirmation` / `dangerous`) and can request approval or deny execution.
2. **`Stop` (Premature-Stop Detector)**: Uses Jev's `Noul` primitive to catch unfinished work, including when the assistant promises to act but stops before calling a tool.

Both hooks skip requests when a local check can decide. They fail open on network errors, timeouts, or missing credentials, leaving Antigravity's permissions in force.

---

## Installation

Install directly from this repository using the Antigravity CLI:

```bash
agy plugin install ./plugins/jev-judge
```

Validate the plugin locally:

```bash
agy plugin validate --strict ./plugins/jev-judge
```

---

## Configuration

Run `/jev-setup` in chat for an interactive walkthrough, or configure via environment variables / `$PLUGIN_DATA/config.json`.

### Priority Order

1. **Environment variables** (highest priority):
   - `TYPESAFE_API_KEY` — Your TypeSafe AI API key (`https://console.typesafe.ai/keys`)
   - `TYPESAFE_BASE_URL` — Custom API gateway or endpoint (default: `https://api.typesafe.ai`)
   - `JEV_MODEL` — System One model alias (default: `jev-latest`)
   - `JEV_TIMEOUT_MS` — Request timeout in milliseconds (default: `2000`)
   - `JEV_JUDGE_DISABLED` — Set to `1` or `true` to disable both hooks
   - `JEV_JUDGE_DEBUG` — Set to `1` or `true` to log decisions to `$PLUGIN_DATA/jev-judge.log`
2. **Persistent config file** (`$PLUGIN_DATA/config.json`):

```json
{
  "apiKey": "ts_...",
  "baseUrl": "https://api.typesafe.ai",
  "model": "jev-latest",
  "timeoutMs": 2000,
  "disabled": false,
  "debug": false,
  "hooks": {
    "pretool": true,
    "stop": true
  },
  "thresholds": {
    "pretoolAskConfidence": 0.65,
    "pretoolDenyConfidence": 0.85,
    "stopContinueProbability": 0.8
  }
}
```

---

## Architecture

### `PreToolUse` (`scripts/pretool-judge.mjs`)

- **Local Fast-Path**: Recognized simple commands such as `ls`, `cat`, and ordinary `git status` return `{"decision":"allow"}` without a Jev request. Chaining, pipes, redirections, active expansions, and Git diff/log commands bypass this shortcut. The shortcut assumes normal tool and repository configuration; it is not sandboxing.
- **Jev `Choice` Call**: Sends the command, working directory (preferring `toolCall.args.Cwd`), and latest user input to the configured endpoint.
  - `safe` or below the ask threshold: `allow` delegates to the next hook or Antigravity's permission policy; it does not auto-approve.
  - `needs_confirmation` at or above the ask threshold: `ask` respects existing Always Allow grants.
  - `dangerous` at the ask threshold but below the deny threshold: `force_ask` requires a new approval. At or above the deny threshold: `deny`.

### `Stop` (`scripts/stop-judge.mjs`)

- **Eligibility**: Judges idle, error-free normal stops (`NO_TOOL_CALL` in agy 1.5.18 and the documented `model_stop`). A readable transcript tail (up to 64 KB / 80 lines) must contain the user turn boundary and final assistant text; no tool call is required. Eligible turns, including text-only answers, send bounded request, response, and tool evidence to the configured endpoint.
- **Continuation**: Requests another pass only when Jev's premature-stop probability meets the configured threshold (default `0.80`) and its probability that user input or approval is required is below `0.50`. Missing verdicts allow stop. A previous continuation in the same turn (or `continuationActive`) prevents another nudge. A nudge never grants user approval.

### Reliability & Self-Containment

- Standalone bundled ESM scripts (`scripts/pretool-judge.mjs`, `scripts/stop-judge.mjs`) target Node.js 20+ with **zero external runtime dependencies** and mode `0755`.
- Strict fail-open on missing API key, request timeout, non-2xx HTTP status, network error, or malformed JSON.
