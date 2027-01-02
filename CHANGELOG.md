# Changelog

## 0.1.2

- The store page now has a 30-second video of the tool. Nothing changes in how it works.
- Built with updated tools (TypeScript 7, esbuild 0.28).

## 0.1.1

- The extension is now called Lockkeeper in the stores, without "Nujtech" in front. The extension ID is the same, so nothing changes for people who have it.

## 0.1.0

First public release.

- `lockkeeper scan` lists every MCP server in Claude Code, Claude Desktop, Cursor, VS Code, Codex and Windsurf, and the keys it finds in plain text: tokens, database addresses with a password, keys in headers, arguments, web addresses and JSON values.
- `lockkeeper import` copies the servers into one list, `~/.nujtech/mcp.yaml`, and the keys into the system keychain. It never replaces a different key you already stored, and it lists the settings that stay readable.
- `lockkeeper sync` writes the list to every tool in its own format. Comments, other settings, links to dotfiles, and what you set in the tool (a server switched off, allowed tools) stay as they are. Each file is backed up first; `lockkeeper clean` deletes the backups. A file that can't be read, or can't be edited safely, is left alone.
- Entries edited by hand are reported, not overwritten. `lockkeeper status --check` exits 1 when something is out of sync.
- Project servers: `lockkeeper sync --project DIR` writes files with key names only, ready to commit.
- Launcher, headers helper and a local bridge for tools that can't take a key any other way. The bridge never follows a redirect to another host with your key.
- `lockkeeper risk` points out servers that give agents powerful tools.
- VS Code views for servers and findings, and commands for all of the above.
- Keychains: macOS Keychain, Windows Credential Manager, Secret Service on Linux.
