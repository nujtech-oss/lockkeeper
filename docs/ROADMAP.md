# Roadmap

## v0.1

Scan, import, sync with drift, keychain on three platforms, launcher, headers helper, bridge, risk warnings, CLI and VS Code views. Project-scope sync, `rotate`, `status --check`, fuller `doctor`, release workflow.

## v0.2

- Windows and Linux real-machine runs of `docs/TESTING.md`.
- `cmd /c` project entries for Windows teams, if the Windows run needs them.
- `lockkeeper import --project DIR`: move keys out of a project's committed files into the keychain and write `.nujtech/mcp.yaml`.
- Per-server tool allow lists where the client supports them (Codex `enabled_tools`, VS Code tool sets).

## Later

- Lamplighter link: loops can name the MCP servers they may use, and Lockkeeper writes a loop-only config without the risky ones.
