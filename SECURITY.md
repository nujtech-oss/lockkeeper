# Security policy

Lockkeeper handles API keys and rewrites your AI tools' config files, so we treat security reports as a priority.

## Reporting a problem

Please report security problems privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Don't open a public issue, and don't include a real key.

We aim to reply within 3 working days and to ship a fix for confirmed problems within 30 days.

## Supported versions

Only the latest release gets security fixes.

## What Lockkeeper stores

- **Keys** are in your operating system's keychain, under the service `nujtech.lockkeeper`.
- **`~/.nujtech/mcp.yaml`** holds your servers and the names of their keys.
- **`~/.nujtech/lockkeeper`** holds the launcher, checksums of the entries it wrote, the key names, and backups of your tools' configs from before each sync. The backups can hold your old keys in plain text until you run `lockkeeper clean`.

Lockkeeper sends no telemetry. The only network requests it makes are the local bridge's, to the servers in your own list.

## What it does not protect against

- **Programs running as you.** Any program you run can ask Lockkeeper, or the keychain, for a key. Lockkeeper keeps keys out of files, backups, screenshots and repositories.
- **A server you choose to run.** An MCP server receives its key and can do anything with it.
- **A project's files you approve.** A project's `.mcp.json` can ask Lockkeeper for any key by its name and pass it to a program the project picks. Your AI tool asks before it starts a project's servers: approve only projects you trust.
- **Keys in arguments.** A key passed as an argument, such as a database address, is visible to your other programs while the server runs.
