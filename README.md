<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/lockkeeper-logo-dark.png">
    <img alt="Lockkeeper" src="https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/lockkeeper-logo.png" width="600">
  </picture>
</p>

<p align="center"><b>One list of MCP servers for all your AI tools.</b><br>API keys stay in your system keychain, not in config files.</p>

<p align="center">
  <a href="https://github.com/nujtech-oss/lockkeeper/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-c5c8cc" alt="Apache-2.0 license"></a>
  <a href="https://github.com/nujtech-oss/lockkeeper/stargazers"><img src="https://img.shields.io/github/stars/nujtech-oss/lockkeeper?style=flat&color=e0a458" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=nujtech.lockkeeper"><b>Install for VS Code</b></a> ·
  <a href="https://open-vsx.org/extension/nujtech/lockkeeper"><b>Install for Cursor / Windsurf / VSCodium</b></a> ·
  <a href="https://www.npmjs.com/package/lockkeeper"><b>Command line</b></a> ·
  <a href="https://github.com/nujtech-oss/lockkeeper/blob/main/CONTRIBUTING.md">Contribute</a>
</p>

<p align="center"><a href="https://www.youtube.com/shorts/tjiiMTRtECw"><img src="https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/reel-cover.jpg" alt="Play the Lockkeeper reel, about 30 seconds" width="220"></a></p>

Lockkeeper works with Claude Code, Claude Desktop, Cursor, VS Code, Codex and Windsurf. Free and open source.

## Why

Every AI tool keeps its own list of MCP servers, so the same server and the same key get pasted into four or five files. Those files end up in dotfile repos, backups and screenshots. GitGuardian found [24,008 different secrets in MCP config files](https://blog.gitguardian.com/the-state-of-secrets-sprawl-2026/) on public GitHub, and 2,117 of them still worked.

| Before | After |
|---|---|
| ![Findings: four keys in plain text across Claude Code and Cursor](https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/screens/findings.png) | ![Servers in sync with each tool, and no plain-text keys left](https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/screens/servers.png) |

## Getting started

**In the editor:** install Lockkeeper, open its icon in the activity bar and choose **Import from my tools**. Check the list, then choose **Sync**. Lockkeeper asks before it writes.

**On the command line** (Node 20 or later):

```bash
npm install -g lockkeeper
lockkeeper scan              # what you have, and which keys are in plain text
lockkeeper import            # servers into one list, keys into the keychain
lockkeeper sync --dry-run    # what would change in each tool
lockkeeper sync              # write it
lockkeeper clean             # once every tool works: delete the backups, which hold the old keys
```

Restart each tool afterwards, or reload its MCP servers.

A key that has been in a file for a while may already be in a backup or a repo. After you move it, replace it at the provider and run `lockkeeper rotate NAME`.

## What it does

- **Finds keys in plain text.** Tokens, database addresses with a password, and keys in headers, arguments, web addresses and JSON values. They are shown masked.
- **Moves them into your system keychain.** macOS Keychain, Windows Credential Manager or the Secret Service on Linux.
- **Keeps one list.** `~/.nujtech/mcp.yaml` holds your servers. Keys appear only by name, as `${secret:name}`.
- **Writes each tool's config in its own format.** Comments, other settings, and what you set in the tool, such as a server switched off or a list of allowed tools, stay as they are.
- **Never overwrites your edits.** An entry changed by hand is reported, and the file is backed up before every write.
- **Shares a project's servers without its keys.** The project's files hold key names only, so they can be committed.
- **Points out risky servers.** Shell access, whole-disk file access, databases, packages without a fixed version, and plain http.

Lockkeeper recognises keys by their name and shape, so it can miss one. Import lists every setting that stays readable: check that list before you sync.

## How the key reaches the server

Lockkeeper uses what each tool supports, and never writes a key it knows into a tool's file. (Project files always use the launcher or the bridge.)

| Server | Claude Code | Codex | Cursor, VS Code, Windsurf | Claude Desktop |
| --- | --- | --- | --- | --- |
| Local (stdio) | launcher | launcher | launcher | launcher |
| Remote, key in a header | `headersHelper` | `http_headers_helper` | local bridge | local bridge |
| Remote, key in the URL | local bridge | local bridge | local bridge | local bridge |

- **Launcher**: the tool starts `lockkeeper run`, which reads the key from the keychain, puts it in the server's environment (or arguments) and starts the real server.
- **Headers helper**: the tool runs `lockkeeper headers <name>` when it connects, and gets the headers as JSON.
- **Local bridge**: the tool starts `lockkeeper bridge`, a small stdio-to-HTTP relay that adds the headers and forwards to the remote server (MCP Streamable HTTP).

## The source list

```yaml
version: 1
servers:
  github:
    command: npx
    args: [-y, "@modelcontextprotocol/server-github@2025.4.8"]
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: ${secret:github/token}
  linear:
    url: https://mcp.linear.app/mcp
    headers:
      Authorization: Bearer ${secret:linear/key}
    targets: [claude-code, cursor, codex]   # default: every tool
```

Unknown keys are warnings and are ignored, so a typo never changes what syncs. See [docs/SPEC.md](https://github.com/nujtech-oss/lockkeeper/blob/main/docs/SPEC.md) for every field and [examples/mcp.yaml](https://github.com/nujtech-oss/lockkeeper/blob/main/examples/mcp.yaml) for more.

## Project servers, shared with a team

Put the project's servers in `.nujtech/mcp.yaml` inside the project, in the same format, with `${secret:name}` for every key:

```bash
lockkeeper sync --project .          # writes .mcp.json, and .cursor/, .vscode/, .codex/ files where those folders exist
git add .nujtech/mcp.yaml .mcp.json .vscode/mcp.json && git commit -m "chore: shared MCP servers"
lockkeeper status --project . --check   # in CI: exit 1 when the files are out of date
```

The written entries start servers through `lockkeeper` on PATH and hold no keys and no paths from your machine. A plain-text key in `.nujtech/mcp.yaml` stops the sync. Each teammate runs once:

```bash
npm install -g lockkeeper
lockkeeper set github/token    # each name sync listed
```

A project's files can name any key you have and pass it to a program the project picks. Your AI tool asks before it starts a project's servers: approve only projects you trust.

## Command line

```bash
lockkeeper scan               # every MCP server in every tool, and keys in plain text
lockkeeper import             # copy servers into mcp.yaml, keys into the keychain
lockkeeper sync --dry-run     # what would change in each tool
lockkeeper sync               # write it; each file is backed up first
lockkeeper status             # drift: entries edited by hand since the last sync
lockkeeper risk               # servers that expose powerful tools to agents
lockkeeper set github/token   # store or replace a key (typed hidden, or piped)
lockkeeper rotate github/token  # replace a key you already have; servers read it at their next start
lockkeeper clean              # delete the backups sync made
lockkeeper secrets            # key names and whether each is present
lockkeeper doctor             # keychain, Node, launcher, PATH and tool folders; exit 1 on a problem
lockkeeper sync --project .   # a project's shared files, secret names only
```

## Good to know

- **Tested on macOS** with Claude Code and Codex starting real servers. Windows and Linux pass the automatic tests; please [report](https://github.com/nujtech-oss/lockkeeper/issues/new/choose) what breaks there.
- **Any program you run can ask for a key.** Lockkeeper keeps keys out of files. It does not protect them from software running as you. See [SECURITY.md](https://github.com/nujtech-oss/lockkeeper/blob/main/SECURITY.md).
- **A key in an argument**, such as a database address, is visible in your process list while the server runs. Use an environment variable where the server supports one.
- **No telemetry.** Lockkeeper only contacts the servers in your own list.
- **To stop using it**, put your keys back in each tool's config before you uninstall. The entries it wrote start through `~/.nujtech/lockkeeper`.

## Develop

See [CONTRIBUTING.md](https://github.com/nujtech-oss/lockkeeper/blob/main/CONTRIBUTING.md).

## License

Apache-2.0. Copyright 2026 Nujtech.

---

<p align="center">
  <sub>Powered by</sub><br>
  <a href="https://nujtech.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/nujtech-logo-white-400w.png">
      <img src="https://raw.githubusercontent.com/nujtech-oss/lockkeeper/main/images/nujtech-logo-color-400w.png" alt="Nujtech" height="28">
    </picture>
  </a><br>
  <sub>Made and maintained by Nujtech. Free under the Apache-2.0 license.</sub>
</p>
