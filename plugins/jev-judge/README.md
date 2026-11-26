# Jev Judge (`jev-judge`)

A fast, zero-dependency Google Antigravity CLI plugin powered by [TypeSafe AI](https://docs.typesafe.ai)'s **`jev-latest`** System One decision model.

`jev-judge` adds two low-latency lifecycle hooks to your Antigravity sessions:

1. **`PreToolUse` (`run_command` Smart Guardrail)**: Evaluates non-trivial shell commands using Jev's `Choice` primitive (`safe` / `needs_confirmation` / `dangerous`) with confidence-based escalation to `ask` or `deny`.
2. **`Stop` (Premature-Stop Detector)**: Inspects the bounded tail of the latest coding turn using Jev's `Noul` primitive to catch unfinished work or unresolved errors before the agent stops prematurely.

Both hooks feature **0ms local fast-paths** for trivial cases and **strict fail-open guarantees** so network hiccups, timeouts, or missing credentials never block your workflow.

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

- **0ms Local Fast-Path**: Commands tokenized as strictly single-command, unambiguously read-only operations (`ls`, `pwd`, `cat`, `head`, `tail`, `rg` without `--pre`, `grep`, `find` without `-delete`/`-exec`/`-ok`, `git status`/`diff`/`log`/`branch` read-only, `which`, `echo` without redirection) return `{"decision":"allow"}` immediately without any HTTP call.
- **Metacharacter Guard**: Any shell chaining (`&&`, `||`, `;`), pipe (`|`), redirection (`>`, `<`), subshell (`$(...)`, backticks), or backgrounding (`&`) outside single quotes bypasses the fast-path and is evaluated by Jev.
- **Jev `Choice` Call**: Sends `POST /v1/systemone` with `{ command, cwd, lastUserInput }`:
  - `safe` -> `{"decision":"allow"}`
  - `needs_confirmation` (when `confidence >= pretoolAskConfidence`) -> `{"decision":"ask","reason":"..."}`
  - `dangerous` (when `confidence >= pretoolDenyConfidence`) -> `{"decision":"deny","reason":"..."}` (or `ask` if between `pretoolAskConfidence` and `pretoolDenyConfidence`)

### `Stop` (`scripts/stop-judge.mjs`)

- **0ms Local Fast-Path & Loop Prevention**: Immediately returns `{"decision":"allow"}` when:
  - `continuationActive === true` (prevents infinite continuation loops)
  - `terminationReason !== "NO_TOOL_CALL"`
  - `fullyIdle === false`
  - Latest turn in `transcriptPath` contains no file edits or command executions (pure Q&A)
- **Bounded Tail Read**: Reads at most the trailing 64 KB / 80 lines of `transcriptPath` to keep large sessions fast.
- **Jev `Noul` Call**: Evaluates whether the agent stopped prematurely; only returns `{"decision":"continue","reason":"..."}` when `noul >= stopContinueProbability` (default `0.80`).

### Reliability & Self-Containment

- Standalone bundled ESM scripts (`scripts/pretool-judge.mjs`, `scripts/stop-judge.mjs`) target Node.js 20+ with **zero external runtime dependencies** and mode `0755`.
- Strict fail-open on missing API key, request timeout, non-2xx HTTP status, network error, or malformed JSON.
