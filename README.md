# antigravity-plugins

A TypeScript monorepo of self-contained plugins for Google Antigravity CLI.

## Plugins

| Plugin | Description | Path |
| --- | --- | --- |
| [`jev-judge`](./plugins/jev-judge/README.md) | Jev shell command guardrail, premature-stop detector, and on-demand MCP judgment tool. | `./plugins/jev-judge` |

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

## Releasing a Plugin

`marketplace.json` points each plugin at a GitHub release archive. Build the archive from the committed plugin directory. Pinning the timestamp to the plugin's last commit makes the archive byte-for-byte reproducible, so `marketplace.json` changes do not alter its hash:

```bash
mkdir -p dist
git archive --format=zip --mtime="$(git log -1 --format=%cI -- plugins/jev-judge)" \
  -o dist/jev-judge-0.1.0.zip HEAD:plugins/jev-judge -- ':!src' ':!tests'
agy plugin validate --strict dist/jev-judge-0.1.0.zip
sha256sum dist/jev-judge-0.1.0.zip
```

Set `source.sha256` in `marketplace.json` to that hash, then upload the same file as the asset of the `jev-judge-v0.1.0` GitHub release. `bun run validate:marketplace` downloads the archive, so it passes only after the release is public.

## License

[MIT](./LICENSE). Bundled third-party code keeps its own license; see each plugin's `THIRD_PARTY_NOTICES.txt`.
