# antigravity-plugins

A TypeScript monorepo of self-contained plugins for Google Antigravity CLI.

## Plugins

| Plugin | Description | Path |
| --- | --- | --- |
| [`jev-judge`](./plugins/jev-judge/README.md) | Jev shell command guardrail, premature-stop detector, and on-demand MCP judgment tool. | `./plugins/jev-judge` |

## Architecture

Every directory under `plugins/<name>/` is a **100% self-contained Antigravity plugin**:

- Shared utilities live in `packages/shared/` at development time and are bundled directly into each plugin's `scripts/*.mjs` at build time via `Bun.build` (targeting Node.js 22+ ESM). The bundles are build output: they are not committed and ship in the release archives.
- Built plugin scripts have **zero external runtime dependencies**, target Node.js 22+, and carry executable permissions (`0755`), so an installed plugin needs neither Bun nor `node_modules`.
- Each release is published as a GitHub release archive and copied to the `dist` branch, which is the branch to install from. `agy` cannot install from third-party marketplaces yet, so `marketplace.json` is used for `agy plugin validate` only.

## Development

```bash
bun install
bun run build
bun run test
bun run typecheck
bun run validate
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the contribution and release process, and [SECURITY.md](./SECURITY.md) to report a vulnerability.

## License

[MIT](./LICENSE). Bundled third-party code keeps its own license; see each plugin's `THIRD_PARTY_NOTICES.txt`.
