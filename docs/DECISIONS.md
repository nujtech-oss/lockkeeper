# Decisions

## 2026-12-07: Name

"Lockkeeper": the keeper of a canal lock, next to Lamplighter (another old trade that keeps things running at night). npm `lockkeeper` was free on Dec 7.

## 2026-12-07: A launcher, not each tool's variable syntax

Each tool expands variables differently (`${VAR}`, `${env:VAR}`, `${input:id}`, none in Codex), and all of them read from the tool's own environment, which GUI apps do not share with your shell. A launcher that reads the keychain works the same in all six tools and never needs the key in any environment the user has to manage. Alternative: write `${env:VAR}` and ask users to export keys; rejected because it moves the key to shell profiles, which is where leaks start.

## 2026-12-07: Helpers where the tool has one, a bridge where it does not

Claude Code (`headersHelper`) and Codex (`http_headers_helper`) can fetch headers at connect time, so remote servers stay remote there. Cursor, VS Code, Windsurf and Claude Desktop cannot, so they get a local stdio bridge. Claude Desktop's config file only runs local servers, so every remote server goes through the bridge there. VS Code's own `inputs` secret storage was considered for VS Code; rejected for now because it prompts once per machine and is not shared with other tools.

## 2026-12-07: `{{secret:name}}` in written configs

`${secret:name}` in mcp.yaml is familiar, but Claude Code, Cursor and VS Code would try to expand it. Written configs use `{{secret:name}}`, which none of them touch.

## 2026-12-07: Two new runtime dependencies

`jsonc-parser` (MIT, Microsoft) edits JSON with comments without reformatting the file; VS Code's `mcp.json` is JSONC. `smol-toml` (BSD-3-Clause) reads Codex's `config.toml`; writes edit only the `[mcp_servers.*]` tables as text so comments elsewhere survive. Both are small and bundled by esbuild.

## 2026-12-07: Sync never overwrites hand edits silently

Each written entry's hash is stored. If the file's entry no longer matches, sync reports a conflict and leaves it. `--force` overwrites. Entries Lockkeeper never wrote are replaced only when they are the same server once keys are templated, which is the import case.

## 2026-12-07: Import keeps where a server was

Imported servers target only the tools they were found in. `targets: all` (or removing `targets`) spreads a server to every tool. Alternative: sync everything everywhere on import; rejected because it would change what each tool does without the user asking.

## 2026-12-07: User scope only for sync

Project files (`.mcp.json` and others) are often committed. Scan reports keys in them; sync does not write them in v0.1. Replaced by the project scope below.

## 2026-12-16: Project scope launches through `lockkeeper` on PATH

The spec draft said project files would hold `${VAR}` references. That needs every teammate to export each key in the environment of every tool, which DECISIONS above rejected for user scope. Instead, project files hold `lockkeeper run` and `lockkeeper bridge` entries with `{{secret:name}}` templates, and each teammate installs the CLI from npm and keeps their own keys in their own keychain. No absolute paths, so the files can be committed. Remote servers always use the bridge in project scope, since a headers helper needs an absolute path. Trade-off: teammates need `lockkeeper` installed; sync and doctor say so.

## 2026-12-16: The CLI ships on npm as part of every release

Project scope needs `npm install -g lockkeeper`, so npm is no longer optional. The release workflow publishes with npm trusted publishing (OIDC, provenance), no token. `.npmignore` keeps the npm package to `out/cli.js` and the docs; `files` in package.json is not used because vsce would apply it to the .vsix too.

## 2026-12-16: Codex headers helper, checked in Codex's source

`codex-rs/rmcp-client/src/http_headers.rs` runs `http_headers_helper` with `sh -c` (Windows `cmd /Q /D /C`) and `env_clear()` plus a short list (HOME, LOGNAME, PATH, SHELL, USER, LANG, LC_ALL, TERM, TMPDIR, TZ). So quoting works, but environment variables do not reach the helper. Lockkeeper quotes paths only when needed (works with or without a shell), puts a custom source path on the command line, and on Linux finds the session bus for `secret-tool` itself. Confirmed on 2026-12-29 with the real Codex on macOS.

## 2026-12-29: Detection errs towards the keychain

A setting wrongly taken for a key costs one keychain entry. A key that is missed is copied, readable, into every tool. So names ending in KEY or PASS, addresses with a password and keys inside JSON count as keys, and import lists what stays readable.

## Open questions

- Windows, project scope: committed entries run `lockkeeper`, which npm installs as `lockkeeper.cmd`. Some tools spawn without a shell and need `cmd /c lockkeeper`. Check on Windows (docs/TESTING.md); if it fails, sync can write `cmd /c` entries for Windows-only teams behind a flag.

- macOS: items written by `/usr/bin/security` are readable by `security` without a prompt. If users report Keychain prompts on first launch, document "Always Allow".
