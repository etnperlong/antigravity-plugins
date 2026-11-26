# Contributing

Thanks for helping improve `antigravity-plugins`. Please open an issue before starting a large change, so we can agree on the approach first.

## Setup

You need:

- [Bun](https://bun.sh) at the version pinned in `package.json` (`packageManager`)
- Node.js at the version in `.nvmrc` (`nvm use`) for development and tests. The shipped plugin scripts must still run on Node.js 22+, so keep `@types/node` on major 22.
- The Antigravity CLI (`agy`) to validate plugins

```bash
bun install
bun run build
bun run test
bun run typecheck
agy plugin validate --strict ./plugins/<name>
```

CI runs everything above except `agy`, which it cannot install, so run the `agy plugin validate` check yourself. CI also checks that `bun run build` leaves the committed `THIRD_PARTY_NOTICES.txt` files unchanged. It also runs the built `jev-judge` scripts outside the repository on Node.js 22 and 26.

Dependabot opens weekly PRs for GitHub Actions and dependencies. PRs in the `bundled` group change code that ships inside the plugins, so review them with extra care. If CI reports changed notices, check out the branch, run `bun run build`, and commit the regenerated `THIRD_PARTY_NOTICES.txt`.

## Guidelines

- Write code, comments, and docs in English, and use [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <description>`.
- Edit sources in `src/` and `packages/shared/`. `plugins/<name>/scripts/` is gitignored build output; never commit it. Commit regenerated `THIRD_PARTY_NOTICES.txt` files with the dependency change that produced them.
- Plugins ship without `node_modules`. Keep each bundle self-contained, and register new entry points in `scripts/build.ts`.
- Hooks must fail open: return `{"decision":"allow"}` on missing credentials, timeouts, or bad input.
- Use synthetic data in tests and examples. Never commit real API keys, transcripts, or diagnostics logs.
- [AGENTS.md](./AGENTS.md) documents the hook contracts and the full verification gate for runtime changes.

## Releasing

Maintainers publish each plugin separately. Pushing a tag named `<plugin>-v<version>` runs [the release workflow](./.github/workflows/release.yml). It runs CI, rebuilds the plugin, packs the archive, checks it against `plugin.json` and `marketplace.json`, and then publishes the GitHub release.

1. Bump `version` in `plugins/<plugin>/plugin.json`. Update the plugin's `version` and `source.url` in `marketplace.json`, then commit.
2. Build the archive from that commit and validate it. The script rebuilds the plugin scripts from scratch and packs them with the committed plugin files:

   ```bash
   scripts/release-archive.sh <plugin>   # prints "<sha256>  dist/<plugin>-<version>.zip"
   agy plugin validate --strict dist/<plugin>-<version>.zip
   ```

3. Set the plugin's `source.sha256` in `marketplace.json` to the printed hash, then commit. This commit leaves the plugin directory untouched, so the hash stays valid.
4. Push the branch, then the tag:

   ```bash
   git push origin main
   git tag <plugin>-v<version>
   git push origin <plugin>-v<version>
   ```

After publishing the release, the workflow copies the released plugin to the `dist` branch, which users install from. Then `bun run validate:marketplace` downloads the archive and checks it against the recorded hash.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
