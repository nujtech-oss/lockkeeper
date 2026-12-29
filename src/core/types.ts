// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

/** The AI tools whose MCP config Lockkeeper reads and writes. */
export type ToolId = "claude-code" | "claude-desktop" | "cursor" | "vscode" | "codex" | "windsurf";

export const ALL_TOOLS: ToolId[] = ["claude-code", "claude-desktop", "cursor", "vscode", "codex", "windsurf"];

export type Transport = "stdio" | "http" | "sse";

/** One MCP server, in Lockkeeper's tool-neutral shape. String values may hold `${secret:ref}` templates. */
export interface ServerSpec {
  transport: Transport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

/** A server in the source list (`~/.nujtech/mcp.yaml`). */
export interface SourceServer extends ServerSpec {
  name: string;
  /** Tools to sync to. Empty means every tool. */
  targets: ToolId[];
  enabled: boolean;
}

export interface SourceList {
  servers: SourceServer[];
  errors: string[];
  warnings: string[];
}

export type Scope = "user" | "project" | "local";

/** A server entry found in one tool's config file. */
export interface FoundServer {
  tool: ToolId;
  file: string;
  scope: Scope;
  /** For local-scope Claude Code entries: the project path the entry belongs to. */
  project?: string;
  name: string;
  /** The entry as the tool sees it, decoded from a Lockkeeper launcher when `managed`. */
  spec: ServerSpec;
  raw: unknown;
  /** True when the entry was written by Lockkeeper (it launches through Lockkeeper). */
  managed: boolean;
  /** Settings Lockkeeper could not represent, e.g. an `inputs` reference. Kept as text for the report. */
  notes: string[];
}

/** A secret found in plain text in a config file. */
export interface Finding {
  tool: ToolId;
  file: string;
  server: string;
  /** Where in the entry, e.g. `env.GITHUB_TOKEN`, `headers.Authorization`, `args[3]`, `url?api_key`. */
  location: string;
  masked: string;
  reason: string;
}

export interface Context {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Absolute path of the Node binary MCP clients should launch Lockkeeper with. */
  nodePath: string;
  /** Absolute path of the stable launcher script (`~/.nujtech/lockkeeper/lockkeeper.js`). */
  launcherPath: string;
  /**
   * Project scope: entries go into files that are often committed and shared, so they launch through
   * `lockkeeper` on PATH instead of absolute paths, and remote secrets always go through the bridge.
   */
  portable?: boolean;
}
