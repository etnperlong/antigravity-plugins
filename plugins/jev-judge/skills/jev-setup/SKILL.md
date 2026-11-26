---
name: jev-setup
description: >-
  Configure or update the Jev Judge plugin's persistent settings in
  $PLUGIN_DATA/config.json, including the TypeSafe API key, custom gateway
  baseUrl, Jev model name, request timeout, confidence thresholds, hook
  toggles, and debug logging. Use when the user runs /jev-setup or asks to
  configure, tune, disable, or troubleshoot jev-judge.
---

# Jev Judge Setup

Guide the user through configuring `jev-judge` via its persistent plugin data
file (`$PLUGIN_DATA/config.json`) or environment variables.

## Configuration Priority

`jev-judge` resolves settings in the following order (highest to lowest):

1. **Environment variables** (override file settings):
   - `TYPESAFE_API_KEY`: TypeSafe AI API key (get one at `https://console.typesafe.ai/keys`)
   - `TYPESAFE_BASE_URL`: API base URL or custom gateway (default: `https://api.typesafe.ai`)
   - `JEV_MODEL`: System One model alias (default: `jev-latest`)
   - `JEV_TIMEOUT_MS`: HTTP timeout in milliseconds (default: `2000`)
   - `JEV_JUDGE_DISABLED`: Set to `1` or `true` to disable hooks and MCP judge calls
   - `JEV_JUDGE_DEBUG`: Set to `1` or `true` to write metadata-only diagnostics to `$PLUGIN_DATA/jev-judge-diagnostics.jsonl`
2. **Persistent config file**: `$PLUGIN_DATA/config.json` (survives plugin updates)
3. **Built-in defaults**

## Interactive Setup Workflow

### Step 1: Locate `$PLUGIN_DATA/config.json`

Check whether `PLUGIN_DATA` is exported in the current environment, or resolve
the installed plugin data directory for `jev-judge`:

```bash
PLUGIN_DATA_DIR="${PLUGIN_DATA:-$HOME/.gemini/config/plugin-data/jev-judge}"
echo "Config path: ${PLUGIN_DATA_DIR}/config.json"
```

If `${PLUGIN_DATA_DIR}/config.json` already exists, inspect its non-secret fields
(never print the raw `apiKey` value—mask it as `set` / `unset`).

### Step 2: Gather User Preferences

Ask the user which settings they want to configure or update:

1. **API Key**: Stored in `config.json` as `apiKey` (or recommend setting
   `TYPESAFE_API_KEY` in their shell profile instead so no secret is written to disk).
2. **Base URL (`baseUrl`)**: Default `https://api.typesafe.ai`, or a custom gateway URL.
3. **Model (`model`)**: Default `jev-latest`.
4. **Timeout (`timeoutMs`)**: Default `2000` (must stay well under the 5s hook timeout).
5. **Hook toggles (`hooks.pretool`, `hooks.stop`)**: Both default to `true`.
6. **Thresholds (`thresholds`)**:
   - `pretoolAskConfidence`: Default `0.65` (minimum confidence to prompt before running impactful commands)
   - `pretoolDenyConfidence`: Default `0.85` (minimum confidence to hard-block dangerous commands)
   - `stopContinueProbability`: Default `0.80` (minimum Noul probability to block premature stops)
7. **Debug logging (`debug`)**: Default `false`. Enable for troubleshooting, then inspect only metadata in `jev-judge-diagnostics.jsonl`. The old `jev-judge.log` may contain raw commands; do not print it.

### Step 3: Write `$PLUGIN_DATA/config.json` Securely

Create the directory if missing, write valid JSON matching the schema below, and
restrict file permissions to `0600` whenever an `apiKey` is stored:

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

Apply restrictive permissions:

```bash
chmod 700 "${PLUGIN_DATA_DIR}"
chmod 600 "${PLUGIN_DATA_DIR}/config.json"
```

### Step 4: Verify Configuration

1. Confirm `${PLUGIN_DATA_DIR}/config.json` parses cleanly as valid JSON.
2. Optionally run a dry-run check against the installed `pretool-judge.mjs` with a
   read-only command (`{"toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}`)
   and verify it returns `{"decision":"allow"}`.
3. For MCP setup, check `jev-judge_system-one` in `/mcp`. Use a synthetic example only if the user authorizes a test request. Missing credentials or connectivity lets hooks defer to Antigravity; the MCP tool reports an error.
