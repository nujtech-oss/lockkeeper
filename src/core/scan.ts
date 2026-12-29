// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { getPath, parseConfig, readText } from "./configFile";
import { decode } from "./render";
import { extractSecrets } from "./secrets";
import { TOOLS } from "./tools";
import { ALL_TOOLS, type Finding, type FoundServer, type Scope, type ToolId } from "./types";

export interface ScanOptions {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Project folders whose project-scope files (.mcp.json, .cursor/mcp.json, ...) are scanned too. */
  workspaces?: string[];
  tools?: ToolId[];
}

export interface ToolFile {
  tool: ToolId;
  file: string;
  scope: Scope;
  exists: boolean;
  error?: string;
}

export interface ScanResult {
  files: ToolFile[];
  servers: FoundServer[];
  findings: Finding[];
}

function entriesOf(tool: ToolId, file: string, scope: Scope, map: Record<string, unknown>, project?: string): FoundServer[] {
  return Object.entries(map).map(([name, raw]) => {
    const d = decode(tool, raw);
    return { tool, file, scope, project, name, spec: d.spec, raw, managed: d.managed, notes: d.notes };
  });
}

export async function scanFile(tool: ToolId, file: string, scope: Scope): Promise<{ file: ToolFile; servers: FoundServer[] }> {
  const t = TOOLS[tool];
  let text: string | undefined;
  try {
    text = await readText(file);
  } catch (e) {
    return { file: { tool, file, scope, exists: true, error: (e as Error).message }, servers: [] };
  }
  if (text === undefined) return { file: { tool, file, scope, exists: false }, servers: [] };
  const { data, error } = parseConfig(text, t.format);
  const servers = entriesOf(tool, file, scope, getPath(data, t.root));
  if (tool === "claude-code" && scope === "user") {
    // Local-scope servers live in the same file, under projects[<path>].mcpServers.
    for (const [proj, cfg] of Object.entries(getPath(data, ["projects"]))) {
      const m = cfg && typeof cfg === "object" ? getPath(cfg as Record<string, unknown>, ["mcpServers"]) : {};
      servers.push(...entriesOf(tool, file, "local", m, proj));
    }
  }
  return { file: { tool, file, scope, exists: true, error }, servers };
}

export function findingsFor(s: FoundServer): Finding[] {
  return extractSecrets(s.name, s.spec).secrets.map((x) => ({
    tool: s.tool,
    file: s.file,
    server: s.scope === "local" ? `${s.name} (project ${s.project})` : s.name,
    location: x.location,
    masked: x.value.length <= 8 ? "****" : `${x.value.slice(0, 4)}…(${x.value.length} chars)`,
    reason: x.reason,
  }));
}

/** Reads every MCP config Lockkeeper knows about. Read only. */
export async function scan(opts: ScanOptions): Promise<ScanResult> {
  const out: ScanResult = { files: [], servers: [], findings: [] };
  for (const tool of opts.tools ?? ALL_TOOLS) {
    const t = TOOLS[tool];
    const targets: Array<[string, Scope]> = [[t.userFile(opts.home, opts.platform, opts.env), "user"]];
    if (t.projectFile) for (const ws of opts.workspaces ?? []) targets.push([t.projectFile(ws), "project"]);
    for (const [file, scope] of targets) {
      const r = await scanFile(tool, file, scope);
      out.files.push(r.file);
      out.servers.push(...r.servers);
    }
  }
  for (const s of out.servers) out.findings.push(...findingsFor(s));
  return out;
}
