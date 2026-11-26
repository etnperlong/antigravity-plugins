# Jev Judge (`jev-judge`)

A self-contained Google Antigravity CLI plugin powered by [TypeSafe AI](https://docs.typesafe.ai)'s System One decision model.

`jev-judge` adds two lifecycle hooks and one on-demand MCP tool:

1. **`PreToolUse` (`run_command` Smart Guardrail)**: Evaluates non-trivial shell commands using Jev's `Choice` primitive (`safe` / `needs_confirmation` / `dangerous`) and can request approval or deny execution.
2. **`Stop` (Premature-Stop Detector)**: Uses Jev's `Noul` primitive to catch unfinished work, including when the assistant promises to act but stops before calling a tool.
3. **`judge` (MCP)**: Applies user-defined Choice and Noul questions to a supplied text or JSON state; returns typed answers by question ID.

Both hooks skip requests when a local check can decide. They fail open on network errors, timeouts, or missing credentials, leaving Antigravity's permissions in force.

---

## Installation

**From GitHub (recommended):** Install the latest release from the `dist` branch, which holds each plugin exactly as released:

```bash
agy plugin install https://github.com/etnperlong/antigravity-plugins/tree/dist/plugins/jev-judge
```

Do not install from `main`: it has no built `scripts/`, so the hooks and MCP server would not run. Antigravity cannot install from third-party marketplaces yet, so `jev-judge@antigravity-plugins` does not work.

**From a release archive:** Download `jev-judge-<version>.zip` from the [releases page](https://github.com/etnperlong/antigravity-plugins/releases), extract it, and install the extracted directory:

```bash
unzip jev-judge-<version>.zip -d jev-judge
agy plugin validate --strict ./jev-judge
agy plugin install ./jev-judge
```

**From source:** The plugin scripts are build output and are not committed, so build them with [Bun](https://bun.sh) first:

```bash
git clone https://github.com/etnperlong/antigravity-plugins.git
cd antigravity-plugins
bun install && bun run build
agy plugin install ./plugins/jev-judge
```

For an isolated CLI test, copy the built plugin to `.agents/plugins/jev-judge` in a fresh workspace instead of installing it globally. Set `JEV_JUDGE_DATA_DIR` to a private directory in that workspace's launch environment to isolate its configuration and diagnostics from other installs.

---

## Configuration

Run `/jev-judge:jev-setup` in chat for an interactive walkthrough, or configure via environment variables and the plugin's `config.json`.

### Priority Order

1. **Environment variables** (highest priority):
   - `TYPESAFE_API_KEY` — Your [TypeSafe API key](https://console.typesafe.ai/keys), or the bearer token for a custom gateway
   - `TYPESAFE_BASE_URL` — Optional System One base URL (default: `https://api.typesafe.ai`)
   - `JEV_MODEL` — System One model alias (default: `jev-latest`)
   - `JEV_TIMEOUT_MS` — Request timeout in milliseconds (default: `2000`)
   - `JEV_JUDGE_DISABLED` — Set to `1` or `true` to disable both hooks and judge calls
   - `JEV_JUDGE_DEBUG` — Set to `1` or `true` to write metadata-only diagnostics
2. **Persistent `config.json`**: The data directory is resolved in this order: `JEV_JUDGE_DATA_DIR`, Antigravity's `PLUGIN_DATA`, then `~/.gemini/config/plugin-data/jev-judge`. The fallback also works for workspace installs where `agy` leaves `PLUGIN_DATA` blank. Keep the file private if it contains an API key.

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

### Optional: Route Through a Third-Party Gateway

If neither `TYPESAFE_BASE_URL` nor `baseUrl` is set, both hooks and the `judge` MCP tool use the official TypeSafe API at `https://api.typesafe.ai`. A custom gateway must expose the native System One request and response format and accept bearer authentication; an OpenAI-compatible endpoint alone is not enough.

**Bifrost example** ([native TypeSafe integration](https://docs.getbifrost.ai/integrations/typesafe-sdk)): Configure your upstream TypeSafe API key on the Bifrost `typesafe` provider. If Bifrost authentication is enabled, use its virtual key as the plugin credential. In Bash, before launching `agy`:

```bash
export TYPESAFE_BASE_URL="https://bifrost.example.com/typesafe"
read -rsp "Bifrost virtual key: " TYPESAFE_API_KEY; printf '\n'
export TYPESAFE_API_KEY
```

In fish, use `set -gx TYPESAFE_BASE_URL 'https://bifrost.example.com/typesafe'` and `read -gsx -P 'Bifrost virtual key: ' TYPESAFE_API_KEY` instead.

Alternatively, merge these fields into the plugin's `config.json` and keep the file private. Environment variables override the file. Restart Antigravity after changing the configuration so the MCP server picks it up.

```json
{
  "baseUrl": "https://bifrost.example.com/typesafe",
  "apiKey": "<Bifrost virtual key>"
}
```

The plugin sends `POST https://bifrost.example.com/typesafe/v1/systemone`. Use the final URL (redirects are not followed), not Bifrost’s `/v1/decisions` route, which uses a different API format. The default model remains `jev-latest`.

### Diagnostics and Privacy

- Debug logging is off by default. When enabled, `jev-judge-diagnostics.jsonl` in the resolved data directory records local skip reasons, decisions, error categories, actual model, elapsed request time, and token counts when supplied. It does not record commands, transcripts, credentials, or raw provider errors.
- Older versions wrote to `jev-judge.log`. The plugin leaves that file untouched; it can contain raw commands. Review or remove it privately if no longer needed.
- Hooks send bounded command or turn evidence to the configured endpoint. `judge` sends only its caller-supplied state and questions; it cannot read files, browse, or run commands. Common recognizable secrets are masked before sending, but redaction cannot guarantee that proprietary data or all secrets are removed. Only provide content you are authorized to send.

### Using the MCP Tool

In an enabled plugin, run `/mcp` to check the `jev-judge_system-one` server. The `judge` tool reuses the configuration above. Keep Antigravity's confirmation policy for the tool; call it only for an explicitly authorized external judgment. Example prompt:

> /jev-judge:jevify Use Jev Judge's MCP tool to classify this synthetic test result: “Two assertions failed after a package update.” Use Noul to judge whether all tests passed and report the returned probability.

The tool accepts one state and a map of named `noul` or `choice` questions. Each question supplies `instructions`; Choice additionally supplies a `criteria` map of labels to descriptions. It returns `model`, `answers`, and optional `usage`. A failed call is an error, not a negative verdict.
One call accepts up to 64 KiB of JSON arguments, 20 questions, 24 labels per Choice, and eight levels of nesting. Use short stable IDs starting with a letter.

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
- **Smoke check**: With debug logs enabled, a completed synthetic question such as “What is 2 + 2?” should produce `stop.jev_decision` with `decision: "allow"`. To test continuation deterministically, use a local System One fixture that returns `stopped_prematurely: 0.96` and `waiting_for_user: 0.02` as Noul probabilities. Confirm `decision: "continue"`, an automatic second model response, then a continuation skip. A prompt that explicitly asks the model to pause can legitimately receive `allow` from a real Jev model.

### Reliability & Self-Containment

- The standalone hook and MCP bundles in `scripts/*.mjs` target Node.js 22+ with no external runtime dependencies and mode `0755`.
- Hooks fail open on missing credentials, timeouts, HTTP failures, or invalid verdicts. Explicit MCP calls report those failures instead.

---

## License

[MIT](./LICENSE). Bundled dependencies are listed with their licenses in [`THIRD_PARTY_NOTICES.txt`](./THIRD_PARTY_NOTICES.txt).
