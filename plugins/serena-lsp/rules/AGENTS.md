# Serena LSP

Tool names below are suffixes; Antigravity prefixes them with this plugin's server namespace, `serena-lsp_serena`.

- **Activate first:** Serena starts with no project. Before your first Serena call in a conversation, call `initial_instructions` to get the session id, then `activate_project` with the absolute workspace root.
- **Navigate semantically:** For source code, map a file with `get_symbols_overview`, read one symbol with `find_symbol` (`include_body`), and trace usage with `find_referencing_symbols`, `find_declaration`, and `find_implementations` before reading whole files or grepping.
- **Refactor through the LSP:** Use `rename_symbol` for renames and `safe_delete_symbol` for deletions; both update every reference. Use `replace_symbol_body`, `insert_before_symbol`, and `insert_after_symbol` for whole-symbol edits, then check `get_diagnostics_for_file`.
- **Native tools for everything else:** Use Antigravity's own file, search, and edit tools for non-code files (Markdown, JSON, YAML, shell configs), small files, and edits of a few lines. Session memory and formatting stay outside Serena.
- **Setup or failures:** For a missing language server, slow indexing, or a wrongly detected language, follow the `serena-setup` skill.
