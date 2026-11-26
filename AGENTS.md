# AGENTS.md

Engineering conventions, non-obvious boundaries, and verification gates for `antigravity-plugins`.

All source code, comments, JSDoc, skills, docs, and Conventional Commits (`<type>(<scope>): <description>`) are English only.

## Runtime vs. Toolchain Boundary

- **Development & bundling use Bun; shipped plugins run on Node.js 22+.** Hooks launch the user's `node` from `PATH`; 22 is the oldest maintained LTS, so keep `@types/node` on major 22 to catch newer APIs. Development and CI use the Node.js LTS in `.nvmrc`. Users installing a plugin via `agy plugin install ./plugins/<name>` receive only that plugin directory (no `node_modules`, no Bun guaranteed).
- **Self-contained bundles:** Keep `packages/shared` dev-time only and bundle every plugin script into standalone, zero-external-dependency Node.js ESM under `plugins/<name>/scripts/*.mjs` (`0755`, `#!/usr/bin/env node`) via `Bun.build({ target: "node", format: "esm", packages: "bundle" })`. Register every new plugin entry point in `scripts/build.ts`.
- **Generated artifacts:** `plugins/<name>/scripts/` is build output and is gitignored; never commit it. Release archives add a fresh build through `scripts/release-archive.sh`. The build also collects licenses for code included in bundles into each plugin's committed `THIRD_PARTY_NOTICES.txt`; commit regenerated notices with dependency changes.
- **Node.js test parity:** Keep Vitest running under Node.js (`bun run test`, preserving the `#!/usr/bin/env node` shebang rather than `--bun`) so tests match the shipped runtime.

## Antigravity Plugin & Hook Contracts

- **Strict manifest schema:** `plugins/<name>/plugin.json` is validated against `https://antigravity.google/schemas/v1/plugin.json` with `additionalProperties: false`. Keep `name` kebab-case, `suggestedPrompts` to at most 3 items, and `logo` as a relative path inside the plugin.
- **Hook launch:** Register handlers in the plugin root's `hooks.json`. Commands run from the plugin root; invoke bundles as `node ./scripts/<hook>.mjs`. Read plugin environment variables at runtime instead of interpolating them into hook commands.
- **Event shapes:** `PreToolUse` and `PostToolUse` wrap handlers in `[{ matcher, hooks: [...] }]`; `Stop`, `SessionStart`, `PreInvocation`, and `PostInvocation` take a flat handler array.
- **Fail-open hooks:** Read and write camelCase JSON. Keep network timeouts below the host's hook timeout. Exit `0` with `{"decision":"allow"}` on missing credentials, timeouts, HTTP failures, or invalid input. For `PreToolUse`, `allow` delegates to host permissions; it is not automatic approval.
- **Marketplace validation caveat:** `agy plugin validate --strict ./marketplace.json` only accepts `"type": "archive"` sources with a live `https://` `.zip` URL and `sha256` (it downloads the archive during validation). Validate unpublished plugins directly via `agy plugin validate --strict ./plugins/<name>`.
- **Distribution:** `agy` 1.5.18 installs `<plugin>@<marketplace>` only from Google's `antigravity-plugins-official` and `antigravity-plugins-partners` catalogs; any other marketplace fails with `unknown marketplace`. `marketplace.json` therefore serves validation only. Users install from the release zip or from the `dist` branch (`agy plugin install https://github.com/<owner>/<repo>/tree/dist/plugins/<name>`), which the release workflow updates. Installing from `main` yields a plugin without `scripts/`.

## Jev Judge Handoff

- **Stop and continuation:** Before changing trigger conditions, read [stop-judge.ts](plugins/jev-judge/src/stop-judge.ts). Real `agy` 1.5.18 emits `NO_TOOL_CALL` and can report `continuationActive: false` after a continuation. Keep the documented `model_stop` alias and the transcript-based guard for a host-authored `Stop hook blocked termination:` step in the same user turn. An incomplete bounded transcript must fail open; a nudge never grants approval.
- **Missing diagnostics:** If the hook runs but produces no log, check the hook process's environment, not the MCP child's. Workspace launches can leave `PLUGIN_DATA` blank. [config.ts](plugins/jev-judge/src/config.ts) resolves `JEV_JUDGE_DATA_DIR`, then `PLUGIN_DATA`, then the private home-directory fallback. Keep diagnostics metadata-only; the legacy `jev-judge.log` may contain raw commands.
- **MCP discovery:** The plugin-root [mcp_config.json](plugins/jev-judge/mcp_config.json) expands `${PLUGIN_ROOT}` in server arguments, unlike hook commands. Keep [judge-mcp.ts](plugins/jev-judge/src/judge-mcp.ts) stdio-only with initialization instructions for agy's lazy tool discovery (`instructions.md`). The tool judges only authorized inline content and reports a failed request as an error, not a negative verdict.
- **System One routing and privacy:** Read [jev-client.ts](packages/shared/src/jev-client.ts) before changing outbound data, verdicts, or gateways. Keep credential redaction and reject redirects. The wire contract is native `POST /v1/systemone`; for Bifrost use the `/typesafe` base prefix, not `/v1/decisions`. See the [plugin README](plugins/jev-judge/README.md) for setup, namespaced slash commands, and smoke prompts.

## Serena LSP Boundaries

- **Plugin MCP cwd:** `agy` starts plugin MCP servers in the plugin directory, and `mcp_config.json` offers no workspace variable. Never pass Serena's `--project-from-cwd`: it searches upward from the plugin directory, so it finds no project or a wrong git root, and a startup project in single-project mode disables `activate_project`. The rules make the agent activate the workspace root instead.
- **Tool exclusions:** Put exclusions in [serena/context.yml](plugins/serena-lsp/serena/context.yml). Without a startup project, Serena still lists mode-excluded tools over MCP; only context exclusions remove them.
- **Version bumps:** `serena-agent` is pinned in [mcp_config.json](plugins/serena-lsp/mcp_config.json) because the rules and README name its tools. After a bump, rerun a stdio `initialize` + `tools/list` probe from a copy of the plugin outside any git tree, then update the tool names in `rules/AGENTS.md` and the README.

## TypeScript 7 Conventions

- **TS 7 config rules:** `tsconfig.json` omits the removed `baseUrl` option, prefixes `paths` entries with `./`, and sets `"types": ["node"]` explicitly.
- **Bun build script isolation:** Keep `scripts/build.ts` outside `tsconfig.json` includes so Bun globals stay isolated from `@types/node`.

## Context Pointers

- **Hook I/O contracts** (adding or modifying any hook): read `packages/shared/src/hook-io.ts`.

## Verification Gate

For runtime changes, require all applicable checks to pass without errors or warnings:

1. `bun run build && bun run test && bun run typecheck`
2. `agy plugin validate --strict ./plugins/<modified-plugin>`
3. **Standalone bundles:** When bundles change, copy the built plugin outside the repository with no `node_modules`. Exercise affected hook bundles via JSON stdin and the MCP bundle via an MCP client. Confirm Node.js 22+ starts them and returns the expected protocol response.
4. **Host integration:** When changing discovery, hook dispatch, or Stop behavior, test a fresh `agy` workspace with the plugin under `.agents/plugins/` and an isolated `JEV_JUDGE_DATA_DIR`. Use synthetic data and a local System One fixture for a deterministic continuation; confirm a second model response in the same turn and a continuation-skip log. A normal live-endpoint `allow` proves the request path, not the continuation path.
