# Real-machine tests

The unit and end-to-end tests run on real files with a file-backed keychain. These steps cover what
only a real machine can show: keychain prompts, GUI apps with a short PATH, and each tool actually
starting a server. Run them on macOS first; Windows and Linux use the same steps with the notes at
the end. Record each result in the table at the bottom.

Time: about 45 minutes on macOS. You need Node 20+, and at least Claude Code and one of Cursor,
VS Code or Codex installed.

## 0. Build and put the CLI on PATH

```bash
git clone https://github.com/nujtech-oss/lockkeeper && cd lockkeeper
npm ci && npm test && npm run build
npm link                 # puts `lockkeeper` on PATH from this folder
lockkeeper --version     # the version in package.json
lockkeeper doctor        # expect "No problems found."
```

Pass: doctor ends with "No problems found." and shows `macOS Keychain` with
`write, read and delete: ok`.

## 1. Safety copy of every config

```bash
mkdir -p ~/lockkeeper-test-backup
cp ~/.claude.json ~/.cursor/mcp.json ~/.codex/config.toml \
   "$HOME/Library/Application Support/Claude/claude_desktop_config.json" \
   "$HOME/Library/Application Support/Code/User/mcp.json" \
   ~/.codeium/windsurf/mcp_config.json ~/lockkeeper-test-backup/ 2>/dev/null; ls ~/lockkeeper-test-backup
```

Lockkeeper also backs up every file it writes to `~/.nujtech/lockkeeper/backups/`.

## 2. Keychain prompts (macOS)

```bash
printf 'test-value-123' | lockkeeper set lk-test/one
lockkeeper secrets                       # ok      lk-test/one
lockkeeper run --env V={{secret:lk-test/one}} -- /bin/sh -c 'echo "$V"'
```

Pass: prints `test-value-123` with no Keychain dialog. Then open Keychain Access, search
`nujtech.lockkeeper`, and check the item "Lockkeeper: lk-test/one" exists.
If a dialog appears, note its exact text and which button you pressed ("Always Allow" is expected
to stop it coming back).

```bash
printf 'rotated-456' | lockkeeper rotate lk-test/one
lockkeeper run --env V={{secret:lk-test/one}} -- /bin/sh -c 'echo "$V"'   # rotated-456
lockkeeper rm lk-test/one
```

## 3. A test server that proves the key arrives

Use a tiny stdio server that only reports whether its key is set, so no real key is needed:

```bash
mkdir -p ~/lockkeeper-test && cat > ~/lockkeeper-test/echo-server.js <<'JS'
// Minimal MCP stdio server with one tool, "whoami", that reports whether LK_TEST_KEY is set.
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "lk-echo", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "whoami", description: "Says whether the Lockkeeper test key reached this server", inputSchema: { type: "object", properties: {} } }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: process.env.LK_TEST_KEY === "lk-secret-789" ? "KEY OK" : "KEY MISSING" }] } });
  else if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
});
JS
printf 'lk-secret-789' | lockkeeper set lk-test/key
```

Add it to `~/.nujtech/mcp.yaml` (create the file if `lockkeeper doctor` said it does not exist):

```yaml
version: 1
servers:
  lk-echo:
    command: node
    args: ["/Users/YOU/lockkeeper-test/echo-server.js"]
    env:
      LK_TEST_KEY: ${secret:lk-test/key}
```

```bash
lockkeeper sync --dry-run    # "add lk-echo ... (secrets via launcher)" for each installed tool
lockkeeper sync
grep -r "lk-secret-789" ~/.claude.json ~/.cursor ~/.codex "$HOME/Library/Application Support/Claude" "$HOME/Library/Application Support/Code/User/mcp.json" ~/.codeium 2>/dev/null || echo "no key in any config: pass"
```

## 4. Each tool starts the server (launcher)

For each installed tool, restart it, then ask: "Use the lk-echo whoami tool".

| Tool | How to restart | Pass |
| --- | --- | --- |
| Claude Code | New `claude` session; `/mcp` lists lk-echo as connected | Reply contains `KEY OK` |
| Claude Desktop | Quit fully (Cmd+Q) and reopen; check Settings > Developer | `KEY OK` |
| Cursor | Settings > MCP, toggle lk-echo off and on | `KEY OK` |
| VS Code | Command Palette > "MCP: List Servers" > lk-echo > Start | `KEY OK` in Copilot Chat (agent mode) |
| Codex | New `codex` session; `/mcp` lists lk-echo | `KEY OK` |
| Windsurf | Cascade > MCP > refresh | `KEY OK` |

Claude Desktop and Cursor started from the Dock have a short PATH. A pass here proves the absolute
Node path in the written entry works.

## 5. Remote server with a header key (helper and bridge)

Use any remote MCP server you have a key for (Linear, GitHub Copilot MCP, your own). Example:

```bash
printf '%s' "$YOUR_LINEAR_KEY" | lockkeeper set linear/key
```

```yaml
  linear:
    url: https://mcp.linear.app/mcp
    headers:
      Authorization: Bearer ${secret:linear/key}
```

```bash
lockkeeper sync
```

- Claude Code: `/mcp` shows linear connected (headersHelper).
- Codex: `/mcp` shows linear connected (http_headers_helper). This is the Codex helper check.
  Codex runs the helper with `sh -c` and a cleared environment, so also run what Codex runs:
  ```bash
  env -i HOME="$HOME" PATH=/usr/bin:/bin sh -c "$(grep http_headers_helper ~/.codex/config.toml | sed 's/^[^"]*"//; s/"$//; s/\\"/"/g')"
  ```
  Pass: prints `{"Authorization":"Bearer ..."}`. Do not paste this output anywhere; it holds the key.
- Cursor, VS Code, Windsurf, Claude Desktop: the server is connected through the local bridge and
  lists its tools.

## 6. Drift and backups

Edit `~/.cursor/mcp.json` by hand: add `"--env", "X=1"` inside lk-echo's args. Then:

```bash
lockkeeper status            # conflict  lk-echo: edited by hand since the last sync
lockkeeper status --check; echo "exit $?"   # exit 1
lockkeeper sync --force      # overwrites; backup path printed
ls ~/.nujtech/lockkeeper/backups/cursor/
```

## 7. Project scope (shared files)

```bash
mkdir -p ~/lockkeeper-test/app/.nujtech ~/lockkeeper-test/app/.vscode && cd ~/lockkeeper-test/app
cat > .nujtech/mcp.yaml <<'YAML'
version: 1
servers:
  lk-echo:
    command: node
    args: ["/Users/YOU/lockkeeper-test/echo-server.js"]
    env:
      LK_TEST_KEY: ${secret:lk-test/key}
YAML
lockkeeper sync --project .
cat .mcp.json .vscode/mcp.json     # command "lockkeeper", no /Users paths except the one you typed
claude                              # in this folder: approve the project server, ask for whoami
```

Pass: `KEY OK` in Claude Code started in this folder, and in VS Code opened on this folder.
Also paste a real key into `.nujtech/mcp.yaml` instead of `${secret:...}` and check
`lockkeeper sync --project .` refuses with "looks like a plain-text secret".

## 8. Clean up

```bash
lockkeeper rm lk-test/key
# remove lk-echo (and linear if you added it) from ~/.nujtech/mcp.yaml, then:
lockkeeper sync
rm -rf ~/lockkeeper-test
npm unlink -g lockkeeper
```

## Windows notes

- Run in PowerShell. `lockkeeper doctor` should show `Windows Credential Manager`; check the item in
  Control Panel > Credential Manager > Windows Credentials, target `nujtech.lockkeeper:lk-test/one`.
- In step 3 use `C:/Users/YOU/lockkeeper-test/echo-server.js`.
- Codex on Windows runs the helper with `cmd /Q /D /C`. If the Node path has spaces
  (`C:\Program Files\nodejs\node.exe`), check step 5 especially.
- Project scope: committed entries start `lockkeeper`, which Windows installs as `lockkeeper.cmd`.
  Check whether Claude Code and VS Code start it without a `cmd /c` wrapper (open question in
  `docs/DECISIONS.md`).

## Linux notes

- Needs `secret-tool` (`sudo apt install libsecret-tools`) and an unlocked login keyring.
- Codex clears the environment, including `DBUS_SESSION_BUS_ADDRESS`. Lockkeeper points
  `secret-tool` at `/run/user/<uid>/bus` when the variable is missing; step 4 with Codex checks it.

## Results

| Step | macOS | Windows | Linux | Notes |
| --- | --- | --- | --- | --- |
| 0 doctor | | | | |
| 2 keychain, no prompt | | | | |
| 4 Claude Code | | | | |
| 4 Claude Desktop | | | | |
| 4 Cursor | | | | |
| 4 VS Code | | | | |
| 4 Codex | | | | |
| 4 Windsurf | | | | |
| 5 Claude Code helper | | | | |
| 5 Codex helper | | | | |
| 5 bridge | | | | |
| 6 drift | | | | |
| 7 project scope | | | | |
