# Serena LSP (`serena-lsp`)

A declarative Google Antigravity CLI plugin that runs [Serena](https://github.com/oraios/serena) as a semantic, language-server-backed MCP server.

`serena-lsp` adds:

1. **`serena` (MCP, namespaced `serena-lsp_serena`)**: 13 Serena tools for symbol overviews, symbol lookup, references, declarations, implementations, diagnostics, LSP renames, safe deletes, and whole-symbol edits.
2. **Always-on rules** (`rules/AGENTS.md`): prefer semantic navigation and LSP refactoring for source code; keep native tools for everything else.
3. **`/serena-lsp:serena-setup`**: an interactive skill that checks prerequisites, pre-warms Serena, configures `.serena/project.yml`, and diagnoses common failures.

The plugin has no hooks and no build step. Serena's file, shell, text-search, regex-edit, config, memory, and onboarding tools are hidden, so it does not duplicate Antigravity's native tools or an external memory system.

---

## Prerequisites

- [uv](https://docs.astral.sh/uv/getting-started/installation/), with `uvx` on the `PATH` that Antigravity starts with.
- The language servers for your stack. Serena installs some of them itself:

| Language | Requirement |
| --- | --- |
| TypeScript/JavaScript | `node` and `npm` (Serena installs `typescript-language-server`) |
| Python | None (Serena installs pyright) |
| Go | `go` and `gopls` |
| Rust | `rustup` or `rust-analyzer` |
| C/C++ | None on Linux x64 and macOS (Serena downloads clangd); `clangd` elsewhere |

---

## Installation

**From GitHub (recommended):** Install the latest release from the `dist` branch:

```bash
agy plugin install https://github.com/etnperlong/antigravity-plugins/tree/dist/plugins/serena-lsp
```

**From a release archive:** Download `serena-lsp-<version>.zip` from the [releases page](https://github.com/etnperlong/antigravity-plugins/releases), then:

```bash
unzip serena-lsp-<version>.zip -d serena-lsp
agy plugin validate --strict ./serena-lsp
agy plugin install ./serena-lsp
```

**From source:** The plugin has no build output, so `main` installs directly:

```bash
git clone https://github.com/etnperlong/antigravity-plugins.git
agy plugin install ./antigravity-plugins/plugins/serena-lsp
```

**Pre-warm (optional, recommended):** The first launch downloads Serena into uv's cache (about 8 s); later launches take about 1 s and work offline. Warm the cache once per machine:

```bash
uvx --from serena-agent==2.1.0 serena --version
```

The version is pinned, so `uv tool install` is unnecessary.

---

## How It Works

`mcp_config.json` launches:

```text
uvx --from serena-agent==2.1.0 serena start-mcp-server \
  --context ${PLUGIN_ROOT}/serena/context.yml --agent-interface tools --mode no-memories \
  --enable-web-dashboard false --enable-gui-log-window false
```

- **Pinned release:** `serena-agent==2.1.0` comes from PyPI. A `git+https://github.com/oraios/serena` source would fetch on every launch and could change the tool set the rules name.
- **Custom context:** [`serena/context.yml`](./serena/context.yml) narrows Serena's built-in `antigravity` context to the semantic tools. Exclusions live in the context because, without a startup project, Serena still lists mode-excluded tools.
- **Tool interface:** Serena 2 defaults to a single Python REPL tool; `--agent-interface tools` exposes one MCP tool per operation.
- **No dashboard or GUI window:** no browser tab opens and no dashboard port is bound.
- **No `--project-from-cwd`:** Antigravity starts plugin MCP servers in the plugin directory, not the workspace, and `mcp_config.json` has no workspace variable. That flag would search upward from the plugin directory, finding no project or a wrong git root, and a startup project in single-project mode blocks switching. Serena therefore starts without a project, and the rules tell the agent to call `initial_instructions` and then `activate_project` with the workspace root.

## Usage

Ask about code in terms of symbols:

- "Outline `src/server.ts` and show the body of `handleRequest`."
- "Find every caller of `parseConfig`."
- "Rename `UserStore` to `AccountStore` across the project."

The exposed tools are `activate_project`, `initial_instructions`, `get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, `find_declaration`, `find_implementations`, `get_diagnostics_for_file`, `rename_symbol`, `safe_delete_symbol`, `replace_symbol_body`, `insert_before_symbol`, and `insert_after_symbol`.

## Files Serena Writes

- `<project>/.serena/`: `project.yml` (language and ignore settings), a symbol `cache/`, `project.local.yml`, and a `.gitignore`. Commit `project.yml` only if you want shared settings.
- `~/.serena/`: global `serena_config.yml` (including the list of activated project paths), downloaded language servers, and logs.

Serena runs locally. It downloads language servers from fixed hosts on first use, and it runs a project's `activation_command` only for projects that match `trusted_project_path_patterns` in `~/.serena/serena_config.yml` (empty by default).

## Troubleshooting

Run `/serena-lsp:serena-setup` for a guided check. Common cases:

| Symptom | Fix |
| --- | --- |
| `serena-lsp_serena` missing or failed in `/mcp` | Make sure `uvx` is on Antigravity's `PATH`, pre-warm the cache, and restart Antigravity. |
| `No active project` | The agent must call `initial_instructions`, then `activate_project` with the workspace root. |
| Missing language server binary | Install it from the prerequisites table, then activate the project again. |
| Slow first query in a large repository | Index once: `uvx --from serena-agent==2.1.0 serena project index .` |
| Wrong language detected | Set `language_servers` in `.serena/project.yml`, then restart the server from `/mcp`. |
| Empty TypeScript references | Add a `tsconfig.json` or `jsconfig.json` that includes the files. |

Logs are in `~/.serena/logs/`.

## License

[MIT](./LICENSE). The plugin only launches Serena; `uvx` downloads it at runtime and it is not bundled. Serena is licensed GPL-3.0-or-later, with its SolidLSP library under MIT.
