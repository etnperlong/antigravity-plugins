# antigravity-plugins

A TypeScript monorepo of self-contained plugins for Google Antigravity CLI.

## Plugins

| Plugin | Description | Path |
| --- | --- | --- |
| [`jev-judge`](./plugins/jev-judge/README.md) | System One shell command guardrail (`PreToolUse`) and premature-stop detector (`Stop`) powered by TypeSafe AI Jev (`jev-latest`). | `./plugins/jev-judge` |

## Architecture

Every directory under `plugins/<name>/` is a **100% self-contained Antigravity plugin**:

- Shared utilities live in `packages/shared/` at development time and are bundled directly into each plugin's `scripts/*.mjs` at build time via `Bun.build` (targeting Node.js 20+ ESM).
- Built plugin scripts have **zero external runtime dependencies**, target Node.js 20+, and carry executable permissions (`0755`) so `agy plugin install ./plugins/<name>` works out of the box without Bun or `node_modules`.
- `marketplace.json` catalogs all plugins for `agy plugin validate`.

## Development

```bash
bun install
bun run build
bun run test
bun run typecheck
bun run validate
```

> **Note on `marketplace.json` validation:** `agy plugin validate --strict ./marketplace.json` fetches each plugin's `source.url` (HTTPS `.zip` archive) and verifies `source.sha256`. Run `bun run validate:marketplace` after publishing the release archive and updating `source.url` and `source.sha256` in `marketplace.json`.
