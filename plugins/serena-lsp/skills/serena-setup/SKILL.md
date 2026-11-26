---
name: serena-setup
description: >-
  Check Serena LSP prerequisites, pre-warm Serena, configure .serena/project.yml, or troubleshoot Serena.
  Use when the user runs /serena-lsp:serena-setup, or when Serena fails to start, misses a language server,
  indexes slowly, or detects the wrong language.
---

# Serena LSP Setup

The plugin starts Serena with `uvx --from serena-agent==2.1.0 serena start-mcp-server ...` (see the plugin's `mcp_config.json`). Run every command below from the workspace root. Ask before installing anything or editing files.

## Step 1: Check uv

Run `command -v uv uvx`. If either is missing, point the user to <https://docs.astral.sh/uv/getting-started/installation/>. Antigravity launches `uvx` from its own `PATH` without a shell, so `uvx` must be on the `PATH` Antigravity starts with, not only in an interactive shell profile.

## Step 2: Check language servers for this stack

Detect the stack from manifest files, then check the matching row. Done when every detected language has its requirement met or reported as missing.

| Stack (manifest) | Serena key | Requirement on the machine |
| --- | --- | --- |
| TypeScript/JavaScript (`package.json`, `tsconfig.json`) | `typescript` | `node` and `npm`; Serena installs `typescript-language-server` itself. Cross-file references need a `tsconfig.json` or `jsconfig.json`. |
| Python (`pyproject.toml`, `requirements.txt`) | `python` | None; Serena installs pyright itself. `python_basedpyright` is an opt-in alternative. |
| Go (`go.mod`) | `go` | `go` and `gopls` (`go install golang.org/x/tools/gopls@latest`). |
| Rust (`Cargo.toml`) | `rust` | `rustup` (Serena adds the `rust-analyzer` component) or `rust-analyzer` on `PATH`. |
| C/C++ (`CMakeLists.txt`, `compile_commands.json`) | `cpp` | None on Linux x64 and macOS, where Serena downloads clangd; elsewhere `clangd` on `PATH`. Accurate results need `compile_commands.json`. |

Check binaries with `command -v node npm go gopls rustup rust-analyzer clangd`. For other languages, `uvx --from serena-agent==2.1.0 serena download-ls-dependencies --help` and its error message list every supported key.

## Step 3: Pre-warm

1. Fill uv's cache so the first session starts in about a second instead of eight: `uvx --from serena-agent==2.1.0 serena --version`. The version is pinned, so `uv tool install` is unnecessary; once cached, startup works offline.
2. Optionally pre-download language servers that Serena installs itself: `uvx --from serena-agent==2.1.0 serena download-ls-dependencies <key>...`.
3. For a large repository, build the symbol cache once: `uvx --from serena-agent==2.1.0 serena project index .`. This also creates `.serena/project.yml` if missing.

## Step 4: Configure `.serena/project.yml` (optional)

Serena creates `.serena/project.yml` on first activation, detecting languages automatically. If the user wants explicit settings, run `uvx --from serena-agent==2.1.0 serena project create . --language <key>` (repeat `--language` per language), or edit the existing file:

- `language_servers`: list of Serena keys from Step 2.
- `ignored_paths`: gitignore-style patterns to skip (generated code, vendored dependencies); `.gitignore` entries are already ignored by default.

Serena also writes `.serena/.gitignore`, `cache/`, and `project.local.yml`; commit `project.yml` only if the team wants shared settings. Leave `activation_command` unset and leave `trusted_project_path_patterns` in `~/.serena/serena_config.yml` alone unless the user explicitly asks: trusted projects can run commands on activation.

## Step 5: Diagnose

| Symptom | Cause and fix |
| --- | --- |
| `serena-lsp_serena` missing or failed in `/mcp` | `uvx` not on Antigravity's `PATH`, or a cold cache timed out. Run Step 3.1 and restart Antigravity. |
| `No active project` | Call `initial_instructions`, then `activate_project` with the absolute workspace root. |
| Error naming a missing binary (`gopls`, `clangd`, `node`, `npm`) | Install the requirement from Step 2, then call `activate_project` again. |
| First symbol query is slow | The language server is indexing. Run `serena project index .` once (Step 3.3). |
| Wrong or missing language | Set `language_servers` in `.serena/project.yml` (Step 4), then restart the server from `/mcp`. |
| TypeScript references come back empty | Add a `tsconfig.json` or `jsconfig.json` that includes the files. |

For deeper checks, run `uvx --from serena-agent==2.1.0 serena project health-check .` and inspect the newest log under `~/.serena/logs/`.
