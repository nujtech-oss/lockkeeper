// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import type { ToolId } from "./types";

/**
 * Where each tool keeps its MCP servers and what its config can do. One place for vendor facts.
 * Checked 2026-12-07 against:
 * - Claude Code: code.claude.com/docs/en/mcp (user + local scope in ~/.claude.json, project .mcp.json,
 *   `${VAR}` / `${VAR:-default}` in command/args/env/url/headers, `headersHelper` command printing JSON).
 * - Claude Desktop: modelcontextprotocol.io/docs/develop/connect-local-servers (claude_desktop_config.json,
 *   stdio servers only; remote servers are added as connectors in the app).
 * - Cursor: cursor.com/docs/mcp (~/.cursor/mcp.json, .cursor/mcp.json, `${env:NAME}`; forum reports that
 *   names ending in _TOKEN or _KEY are not resolved in some builds).
 * - VS Code: code.visualstudio.com/docs/copilot/reference/mcp-configuration (`servers` key, `inputs`,
 *   `${input:id}`, `${env:NAME}`, `envFile`; user file in the profile folder).
 * - Codex: developers.openai.com/codex/mcp (~/.codex/config.toml `[mcp_servers.<name>]`, no interpolation,
 *   `env_vars`, `bearer_token_env_var`, `env_http_headers`, `http_headers_helper`).
 * - Windsurf: ~/.codeium/windsurf/mcp_config.json, `serverUrl` for remote servers, `${env:VAR}`.
 * Re-checked 2026-12-16 against the openai/codex source (codex-rs/rmcp-client/src/http_headers.rs,
 * http-headers-helper/src/lib.rs): `http_headers_helper` is a string run with `sh -c` (Windows: `cmd /Q /D /C`)
 * unless `http_headers_helper_env_vars` is set, in which case it must be an absolute executable path.
 * The helper and stdio servers get a cleared environment (HOME, LOGNAME, PATH, SHELL, USER, LANG, LC_ALL,
 * TERM, TMPDIR, TZ and custom CA variables), so Lockkeeper passes any custom source path as an argument.
 * Headers are cached per connection and refreshed once after a 401 or 403.
 * Re-check on every major release of these tools; never from memory.
 */
export interface ToolInfo {
  id: ToolId;
  label: string;
  format: "json" | "toml";
  /** Key path from the file root to the server map. */
  root: string[];
  /** Field that holds a remote server's URL. */
  urlKey: "url" | "serverUrl";
  /** The tool can connect to remote (HTTP) servers from this file. */
  remote: boolean;
  /** The tool can run a command to fetch HTTP headers at connect time. */
  headersHelper: "headersHelper" | "http_headers_helper" | undefined;
  /** Writes a `type` field on each entry. */
  typeField: boolean;
  userFile(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string;
  /** A folder that exists when the tool is installed. Defaults to the user file's folder. */
  marker?: (home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv) => string;
  projectFile?: (workspace: string) => string;
}

function appData(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || path.join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || path.join(home, ".config");
}

export const TOOLS: Record<ToolId, ToolInfo> = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    format: "json",
    root: ["mcpServers"],
    urlKey: "url",
    remote: true,
    headersHelper: "headersHelper",
    typeField: true,
    userFile: (home, _p, env) => (env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(home, ".claude.json")),
    // ~/.claude.json sits in the home folder, so the home folder says nothing; ~/.claude does.
    marker: (home, _p, env) => env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
    projectFile: (ws) => path.join(ws, ".mcp.json"),
  },
  "claude-desktop": {
    id: "claude-desktop",
    label: "Claude Desktop",
    format: "json",
    root: ["mcpServers"],
    urlKey: "url",
    remote: false,
    headersHelper: undefined,
    typeField: false,
    userFile: (home, p, env) => path.join(appData(home, p, env), "Claude", "claude_desktop_config.json"),
  },
  cursor: {
    id: "cursor",
    label: "Cursor",
    format: "json",
    root: ["mcpServers"],
    urlKey: "url",
    remote: true,
    headersHelper: undefined,
    typeField: false,
    userFile: (home) => path.join(home, ".cursor", "mcp.json"),
    projectFile: (ws) => path.join(ws, ".cursor", "mcp.json"),
  },
  vscode: {
    id: "vscode",
    label: "VS Code",
    format: "json",
    root: ["servers"],
    urlKey: "url",
    remote: true,
    headersHelper: undefined,
    typeField: true,
    userFile: (home, p, env) => path.join(appData(home, p, env), "Code", "User", "mcp.json"),
    projectFile: (ws) => path.join(ws, ".vscode", "mcp.json"),
  },
  codex: {
    id: "codex",
    label: "Codex",
    format: "toml",
    root: ["mcp_servers"],
    urlKey: "url",
    remote: true,
    headersHelper: "http_headers_helper",
    typeField: false,
    userFile: (home, _p, env) => path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml"),
    projectFile: (ws) => path.join(ws, ".codex", "config.toml"),
  },
  windsurf: {
    id: "windsurf",
    label: "Windsurf",
    format: "json",
    root: ["mcpServers"],
    urlKey: "serverUrl",
    remote: true,
    headersHelper: undefined,
    typeField: false,
    userFile: (home) => path.join(home, ".codeium", "windsurf", "mcp_config.json"),
  },
};

export function toolLabel(id: ToolId): string {
  return TOOLS[id].label;
}
