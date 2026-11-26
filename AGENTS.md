# AGENTS.md

Engineering conventions, non-obvious boundaries, and verification gates for `antigravity-plugins`.

All source code, comments, JSDoc, skills, docs, and Conventional Commits (`<type>(<scope>): <description>`) are English only.

## Runtime vs. Toolchain Boundary

- **Development & bundling use Bun; shipped plugins run on Node.js 20+.** Users installing a plugin via `agy plugin install ./plugins/<name>` receive only that plugin directory (no `node_modules`, no Bun guaranteed).
- **Self-contained bundles:** Keep `packages/shared` dev-time only and bundle every plugin script into standalone, zero-external-dependency Node.js ESM under `plugins/<name>/scripts/*.mjs` (`0755`, `#!/usr/bin/env node`) via `Bun.build({ target: "node", format: "esm", packages: "bundle" })`. Register every new plugin entry point in `scripts/build.ts`.
- **Node.js test parity:** Keep Vitest running under Node.js (`bun run test`, preserving the `#!/usr/bin/env node` shebang rather than `--bun`) so tests match the shipped runtime.

## Antigravity Plugin & Hook Contracts

- **Strict manifest schema:** `plugins/<name>/plugin.json` is validated against `https://antigravity.google/schemas/v1/plugin.json` with `additionalProperties: false`. Keep `name` kebab-case, `suggestedPrompts` to at most 3 items, and `logo` as a relative path inside the plugin.
- **Root `hooks.json` & relative commands:** Native plugins load `hooks.json` strictly from `<plugin-root>/hooks.json` and execute commands with `<plugin-root>` as `cwd`. Invoke bundled scripts via relative paths (`node ./scripts/<hook>.mjs`). Read `PLUGIN_ROOT` and `PLUGIN_DATA` from `process.env` at runtime—they are not interpolated into the `command` string.
- **Event shapes:** `PreToolUse` and `PostToolUse` wrap handlers in `[{ matcher, hooks: [...] }]`; `Stop`, `SessionStart`, `PreInvocation`, and `PostInvocation` take a flat handler array.
- **Fail-open & loop-safe hooks:** Hook stdin/stdout payloads use camelCase JSON. Enforce short HTTP timeouts (well below the 5s hook timeout) and fail open (`{"decision":"allow"}`, exit `0`) on missing credentials, timeouts, HTTP errors, or invalid JSON. In `Stop` hooks, allow immediately when `continuationActive === true` to prevent infinite loops.
- **Marketplace validation caveat:** `agy plugin validate --strict ./marketplace.json` only accepts `"type": "archive"` sources with a live `https://` `.zip` URL and `sha256` (it downloads the archive during validation). Validate unpublished plugins directly via `agy plugin validate --strict ./plugins/<name>`.

## TypeScript 7 Conventions

- **TS 7 config rules:** `tsconfig.json` omits the removed `baseUrl` option, prefixes `paths` entries with `./`, and sets `"types": ["node"]` explicitly.
- **Bun build script isolation:** Keep `scripts/build.ts` outside `tsconfig.json` includes so Bun globals stay isolated from `@types/node`.

## Context Pointers

- **Hook I/O contracts** (adding or modifying any hook): read `packages/shared/src/hook-io.ts`.
- **TypeSafe Jev API** (calling `POST /v1/systemone` with `Choice` or `Noul` primitives): read `packages/shared/src/jev-client.ts`.
- **Plugin bundling** (adding a plugin or hook entry point): edit `scripts/build.ts`.
- **Persistent config & debug logging** (env > `$PLUGIN_DATA/config.json` precedence): reference `plugins/jev-judge/src/config.ts`.

## Verification Gate

A change is done only when every check passes with zero errors and zero warnings:

1. `bun run build && bun run test && bun run typecheck`
2. `agy plugin validate --strict ./plugins/<modified-plugin>`
3. **Standalone smoke check** (whenever bundled scripts change): copy `plugins/<name>` to a temporary directory outside the repo (no `node_modules`) and pipe sample stdin JSON into `node ./scripts/<hook>.mjs`, confirming exit `0` and expected camelCase JSON stdout.
