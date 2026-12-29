// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { isMap, parseDocument, type Document } from "yaml";
import { readText } from "./configFile";
import { extractSecrets, secretReason } from "./secrets";
import { ALL_TOOLS, type SourceList, type SourceServer, type ToolId, type Transport } from "./types";

export const SERVER_NAME = /^[A-Za-z0-9_.-]+$/;

export function sourcePath(home: string, env: NodeJS.ProcessEnv): string {
  return env.LOCKKEEPER_SOURCE || path.join(home, ".nujtech", "mcp.yaml");
}

/** A project's own source list. It is meant to be committed, so it may hold secret names only. */
export function projectSourcePath(project: string): string {
  return path.join(project, ".nujtech", "mcp.yaml");
}

export interface ParseOptions {
  /** The file is shared (committed with a project): a plain-text key is an error, not a warning. */
  shared?: boolean;
}

export const SOURCE_HEADER = `# Lockkeeper source list: your MCP servers, in one place.
# Secrets are never stored here. \${secret:name} is read from your OS keychain when a server starts.
# Run \`lockkeeper sync\` after editing to update every tool.
`;

const SERVER_KEYS = new Set(["type", "command", "args", "env", "cwd", "url", "headers", "targets", "enabled"]);

function isStrMap(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Parses mcp.yaml. Unknown keys are warnings and are ignored; a typo never changes what syncs. */
export function parseSource(text: string, opts: ParseOptions = {}): SourceList {
  const out: SourceList = { servers: [], errors: [], warnings: [] };
  if (!text.trim()) return out;
  const doc = parseDocument(text);
  if (doc.errors.length) {
    out.errors.push(...doc.errors.map((e) => e.message.split("\n")[0] as string));
    return out;
  }
  const data = doc.toJS() as unknown;
  if (!isStrMap(data)) {
    out.errors.push("mcp.yaml must be a mapping with a `servers` key");
    return out;
  }
  for (const k of Object.keys(data)) if (k !== "version" && k !== "servers") out.warnings.push(`unknown top-level key "${k}" ignored`);
  if (data.version !== undefined && data.version !== 1) out.errors.push(`unsupported version ${String(data.version)}; this Lockkeeper reads version 1`);
  const servers = data.servers ?? {};
  if (!isStrMap(servers)) {
    out.errors.push("`servers` must be a mapping of server name to settings");
    return out;
  }
  for (const [name, raw] of Object.entries(servers)) {
    const where = `servers.${name}`;
    if (!SERVER_NAME.test(name)) {
      out.errors.push(`${where}: server names may use letters, digits, . _ and - only`);
      continue;
    }
    if (!isStrMap(raw)) {
      out.errors.push(`${where}: must be a mapping`);
      continue;
    }
    for (const k of Object.keys(raw)) if (!SERVER_KEYS.has(k)) out.warnings.push(`${where}: unknown key "${k}" ignored`);
    const strings = (v: unknown, key: string): Record<string, string> | undefined => {
      if (v === undefined) return undefined;
      if (!isStrMap(v)) {
        out.errors.push(`${where}.${key}: must be a mapping`);
        return undefined;
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]));
    };
    const command = typeof raw.command === "string" ? raw.command : undefined;
    const url = typeof raw.url === "string" ? raw.url : undefined;
    if (!command === !url) {
      out.errors.push(`${where}: give exactly one of command (local server) or url (remote server)`);
      continue;
    }
    let transport: Transport = command ? "stdio" : "http";
    if (raw.type !== undefined) {
      if (raw.type === "stdio" || raw.type === "http" || raw.type === "sse") transport = raw.type;
      else out.warnings.push(`${where}: unknown type "${String(raw.type)}" ignored`);
    }
    if ((transport === "stdio") !== !!command) {
      out.errors.push(`${where}: type ${transport} needs ${transport === "stdio" ? "command" : "url"}`);
      continue;
    }
    if (raw.args !== undefined && !Array.isArray(raw.args)) out.errors.push(`${where}.args: must be a list`);
    let targets: ToolId[] = [];
    if (raw.targets !== undefined && raw.targets !== "all") {
      const list = Array.isArray(raw.targets) ? raw.targets : [raw.targets];
      for (const t of list) {
        if (ALL_TOOLS.includes(t as ToolId)) targets.push(t as ToolId);
        else out.warnings.push(`${where}.targets: unknown tool "${String(t)}" ignored (known: ${ALL_TOOLS.join(", ")})`);
      }
      if (!targets.length) out.warnings.push(`${where}: no known targets, so it syncs nowhere`);
      if (!targets.length) targets = [];
    }
    const server: SourceServer = {
      name,
      transport,
      command,
      args: Array.isArray(raw.args) ? raw.args.map((a) => String(a)) : undefined,
      env: strings(raw.env, "env"),
      cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
      url,
      headers: strings(raw.headers, "headers"),
      targets: raw.targets === undefined || raw.targets === "all" ? [...ALL_TOOLS] : targets,
      enabled: raw.enabled !== false,
    };
    for (const [k, v] of [...Object.entries(server.env ?? {}), ...Object.entries(server.headers ?? {})]) {
      const r = secretReason(k, v);
      if (r) (opts.shared ? out.errors : out.warnings).push(`${where}: ${k} looks like a plain-text secret (${r}). Move it with: lockkeeper set ${name}/${k}, then use \${secret:${name}/${k}}`);
    }
    for (const x of extractSecrets(name, server).secrets) {
      if (x.location.startsWith("env.") || x.location.startsWith("headers.")) continue;
      const what = `${where}: ${x.location} looks like a plain-text secret (${x.reason})`;
      if (opts.shared) out.errors.push(`${what}; a shared file may hold secret names only`);
      else out.warnings.push(`${what}. Move it with: lockkeeper set ${x.ref}, then use \${secret:${x.ref}}`);
    }
    if ((server.args ?? []).some((a) => /\$\{secret:/.test(a)))
      out.warnings.push(`${where}: a secret in args is visible in the process list while the server runs; use env if the server supports it`);
    out.servers.push(server);
  }
  return out;
}

export async function loadSource(file: string, opts: ParseOptions = {}): Promise<SourceList & { text: string; exists: boolean }> {
  const text = await readText(file);
  return { ...parseSource(text ?? "", opts), text: text ?? "", exists: text !== undefined };
}

/** Plain object for one server as it is written to mcp.yaml. */
export function serverToYaml(s: SourceServer): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  if (s.transport === "sse") o.type = "sse";
  if (s.command) o.command = s.command;
  if (s.args?.length) o.args = s.args;
  if (s.env && Object.keys(s.env).length) o.env = s.env;
  if (s.cwd) o.cwd = s.cwd;
  if (s.url) o.url = s.url;
  if (s.headers && Object.keys(s.headers).length) o.headers = s.headers;
  if (s.targets.length && s.targets.length < ALL_TOOLS.length) o.targets = s.targets;
  if (!s.enabled) o.enabled = false;
  return o;
}

/** Adds servers to mcp.yaml text, keeping comments and existing servers. */
export function addServers(text: string, servers: SourceServer[]): string {
  const doc: Document = parseDocument(text.trim() ? text : `${SOURCE_HEADER}version: 1\nservers: {}\n`);
  if (!doc.has("version")) doc.set("version", 1);
  if (!isMap(doc.get("servers"))) doc.set("servers", doc.createNode({}));
  for (const s of servers) doc.setIn(["servers", s.name], doc.createNode(serverToYaml(s)));
  const servers0 = doc.get("servers");
  if (isMap(servers0)) servers0.flow = false;
  return doc.toString({ lineWidth: 0 });
}
