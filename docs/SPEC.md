# Lockkeeper v0.1 spec

Lockkeeper keeps one list of MCP servers and syncs it to every AI tool on a developer's machine, with API keys in the OS keychain instead of the tools' config files. It is the developer-desktop half of the "AI agent credential broker" in the Nujtech open source strategy; short-lived, scoped credentials for teams are the paid tier later.

Design note: `lamplighter/docs/next/mcp-vault.md` (Dec 7, 2026).

## 1. Source list v1: `~/.nujtech/mcp.yaml`

Override the path with `LOCKKEEPER_SOURCE`.

| Key | Type | Default | Notes |
| --- | --- | --- | --- |
| `version` | `1` | `1` | Anything else is rejected |
| `servers.<name>` | mapping | | Name: letters, digits, `.`, `_`, `-` |
| `command` | string | | Local (stdio) server. Exactly one of `command` and `url` |
| `args` | list of strings | `[]` | |
| `env` | map | `{}` | |
| `cwd` | string | | |
| `url` | string | | Remote server |
| `headers` | map | `{}` | |
| `type` | `stdio` \| `http` \| `sse` | from `command` / `url` | `sse` is the legacy transport |
| `targets` | `all` or list of tool ids | `all` | `claude-code`, `claude-desktop`, `cursor`, `vscode`, `codex`, `windsurf` |
| `enabled` | bool | `true` | `false` removes the server from every tool but keeps it here |

Any string value may contain `${secret:<name>}`. Secret names: letters, digits, `.`, `_`, `-`, separated by `/`. Unknown keys and tools are warnings and are ignored. A value that looks like a plain-text key is a warning.

## 2. Tool configs (vendor facts in `src/core/tools.ts`, checked 2026-12-07)

| Tool | User file | Server map | Remote URL key | Header helper |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`) | `mcpServers` | `url` | `headersHelper` |
| Claude Desktop | macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\…`, Linux `~/.config/Claude/…` | `mcpServers` | stdio only | none |
| Cursor | `~/.cursor/mcp.json` | `mcpServers` | `url` | none |
| VS Code | `<user config>/Code/User/mcp.json` | `servers` | `url` | none |
| Codex | `~/.codex/config.toml` (`$CODEX_HOME`) | `[mcp_servers.<name>]` | `url` | `http_headers_helper` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers` | `serverUrl` | none |

Scan also reads project files (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.codex/config.toml`) for `--project` folders, and Claude Code local scope (`projects[<path>].mcpServers`). Sync writes user scope, and project scope with `--project` (section 4a).

A tool counts as installed when its config file or its folder exists. Lockkeeper never creates a tool's folder.

## 3. How secrets reach servers

- **Launcher**: `node <state>/lockkeeper.js run [--env K=V]... -- <command> <args>`. Templates in written configs use `{{secret:name}}`, because Claude Code, Cursor and VS Code expand `${…}` themselves. Plain env stays in the entry's `env`. Missing secret: message on stderr, exit 78.
- **Headers helper**: `"<node>" "<state>/lockkeeper.js" headers <name>` prints a JSON object. Reads `mcp.yaml` at connect time, so only the server name is on the command line.
- **Bridge**: `run`-style stdio entry, `bridge --url U --header K=V...`. MCP Streamable HTTP: POST each message with `Accept: application/json, text/event-stream`, keep `Mcp-Session-Id`, send `MCP-Protocol-Version` after initialize, optional GET stream, DELETE on exit. Redirects are followed only on the same host, so a key never reaches another one. 401/403 become JSON-RPC errors for requests. Legacy SSE is not bridged.
- Codex (checked in its source, 2026-12-16) runs `http_headers_helper` with `sh -c` (Windows `cmd /Q /D /C`) and a cleared environment (HOME, PATH, USER and a few more). Paths in the helper are quoted only when they need it, and a custom `LOCKKEEPER_SOURCE` is passed as `--source`, since the variable does not reach the helper.
- The launcher script is the CLI bundle, copied to `~/.nujtech/lockkeeper/lockkeeper.js` on sync, and the Node used is the one running `lockkeeper`; the VS Code extension takes `lockkeeper.nodePath`, or the first Node 20+ it finds on PATH, in the usual folders or through your shell. Homebrew and fnm paths are written as their fixed link, so an upgrade does not break them. An entry that differs only in a Node path that still exists counts as unchanged. Absolute paths, because GUI apps have a short PATH.

## 4. Sync and drift

- State: `~/.nujtech/lockkeeper/state.json` keeps a hash per written entry per tool (`LOCKKEEPER_HOME` moves the folder).
- Per server and tool: `add`, `update`, `replace` (an entry Lockkeeper never wrote, only when it is the same server once keys are templated), `remove` (dropped from mcp.yaml or targets), `unchanged`, `conflict` (edited by hand since the last sync, or a different server with the same name), `skip` (the tool cannot run it; reason shown).
- Lockkeeper owns `type`, `command`, `args`, `env`, `cwd`, `url`, `serverUrl`, `headers`, `http_headers`, `headersHelper` and `http_headers_helper`. Every other field in an entry (`disabled`, `autoApprove`, `enabled_tools`, timeouts) belongs to you: it is carried over and is not drift. Fields that only make sense for a remote server, such as `oauth`, are dropped, and reported, when the entry becomes a local bridge.
- `--force` turns conflicts into updates. Unmanaged servers in a tool's file are never touched.
- JSON and JSONC are edited with `jsonc-parser` (comments and formatting kept). TOML is edited by replacing only the `[mcp_servers.<name>]` tables and their sub-tables.
- Each changed file is backed up to `~/.nujtech/lockkeeper/backups/<tool>/` (last 10 kept) and written through a temp file and rename. The file is read again right before writing, links are followed, and the new text is parsed and compared: if anything but the planned change differs, nothing is written. A file that cannot be read is skipped. `lockkeeper clean` deletes the backups.

## 4a. Project scope (`--project DIR`)

- Source: `DIR/.nujtech/mcp.yaml`, same format, meant to be committed. A plain-text key anywhere in it (env, headers, args, URL) is an error, and nothing is written.
- Files: `.mcp.json` (Claude Code), `.cursor/mcp.json`, `.vscode/mcp.json`, `.codex/config.toml`. A tool's file is written only when its folder is already in the project; `.mcp.json` sits in the root. Claude Desktop and Windsurf have no project file.
- Entries are portable: `command: lockkeeper` with `run` or `bridge` arguments, no absolute paths. Remote servers with secrets always use the bridge, even in Claude Code and Codex, because a helper needs an absolute path.
- Each teammate installs the CLI (`npm install -g lockkeeper`) and stores the named keys in their own keychain (`lockkeeper set NAME`). Sync prints the list.
- Drift state is kept per file (`<tool>@<file>` in state.json), apart from user scope. `status --project DIR --check` exits 1 when the files are out of sync, for CI or a pre-commit hook.

## 5. Keychain

Service `nujtech.lockkeeper`, account = secret name. On macOS, values that are long or not plain ASCII are stored as base64, in several items when needed. Windows takes at most 2,560 bytes per key. macOS via `/usr/bin/security` (`-i` with hex `-X`), Linux via `secret-tool`, Windows via PowerShell P/Invoke of `CredReadW`/`CredWriteW`/`CredDeleteW` with target `nujtech.lockkeeper:<name>`. `LOCKKEEPER_KEYCHAIN=file` uses a 0600 JSON file for tests and CI. On Linux, when `DBUS_SESSION_BUS_ADDRESS` is missing (Codex clears it), `secret-tool` is pointed at `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`. Secret names (not values) are listed in `refs.json`.
