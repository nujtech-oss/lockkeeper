// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { SERVER_NAME } from "./source";
import { extractSecrets } from "./secrets";
import { ALL_TOOLS, type FoundServer, type ServerSpec, type SourceServer, type ToolId } from "./types";

export interface ImportPlan {
  servers: SourceServer[];
  /** Secrets to put in the keychain. Values only live in memory until stored. */
  secrets: Array<{ ref: string; value: string; from: string }>;
  notes: string[];
}

function canon(spec: ServerSpec): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(spec));
}

/**
 * Puts a plan's keys in the keychain and returns its servers. A name that already holds a different key gets
 * a number, so importing never replaces a key.
 */
export async function storeSecrets(p: ImportPlan, keychain: { get(ref: string): Promise<string | undefined>; set(ref: string, value: string): Promise<void> }): Promise<SourceServer[]> {
  let text = JSON.stringify(p.servers);
  const mine = new Set(p.secrets.map((s) => s.ref));
  for (const s of p.secrets) {
    let ref = s.ref;
    for (let i = 2; ; i++) {
      const have = await keychain.get(ref);
      if (have === undefined || have === s.value) break;
      do ref = `${s.ref}-${i}`; while (mine.has(ref) && i++);
    }
    await keychain.set(ref, s.value);
    if (ref !== s.ref) text = text.replaceAll(`\${secret:${s.ref}}`, `\${secret:${ref}}`);
    mine.add(ref);
  }
  return JSON.parse(text) as SourceServer[];
}

export function safeName(name: string): string {
  const n = name.trim().replace(/\s+/g, "-").replace(/[^A-Za-z0-9_.-]/g, "");
  return n || "server";
}

/**
 * Merges user-scope servers from every tool into one list. The same server found in several tools
 * becomes one entry targeted at all of them. Two different servers with the same name keep the first
 * (in tool order) and rename the others `<name>-<tool>`. Servers already in mcp.yaml are left alone.
 */
export function planImport(found: FoundServer[], existing: SourceServer[]): ImportPlan {
  const out: ImportPlan = { servers: [], secrets: [], notes: [] };
  const taken = new Set(existing.map((s) => s.name));
  const byName = new Map<string, Array<{ s: FoundServer; spec: ServerSpec; secrets: ImportPlan["secrets"] }>>();
  const order = (t: ToolId) => ALL_TOOLS.indexOf(t);
  for (const s of [...found].filter((f) => f.scope === "user").sort((a, b) => order(a.tool) - order(b.tool))) {
    const name = SERVER_NAME.test(s.name) ? s.name : safeName(s.name);
    if (name !== s.name) out.notes.push(`${s.tool}: "${s.name}" imported as "${name}"`);
    if (s.notes.length) out.notes.push(`${s.tool}/${s.name}: ${s.notes.join("; ")}. Check this server by hand after sync.`);
    const ex = extractSecrets(name, s.spec);
    const list = byName.get(name) ?? [];
    list.push({ s, spec: ex.spec, secrets: ex.secrets.map((x) => ({ ref: x.ref, value: x.value, from: `${s.tool} ${x.location}` })) });
    byName.set(name, list);
  }
  for (const [name, list] of byName) {
    if (taken.has(name)) {
      out.notes.push(`${name}: already in mcp.yaml, not imported again`);
      continue;
    }
    const groups: Array<{ name: string; raw: ServerSpec; key: string; values: string; tools: ToolId[] }> = [];
    for (const item of list) {
      // Same server when equal once secrets are templated and the secret values match too.
      const key = canon(item.spec);
      const values = JSON.stringify(item.secrets.map((x) => x.value));
      const g = groups.find((x) => x.key === key && x.values === values);
      if (g) g.tools.push(item.s.tool);
      else groups.push({ name: groups.length ? `${name}-${item.s.tool}` : name, raw: item.s.spec, key, values, tools: [item.s.tool] });
    }
    if (groups.length > 1) out.notes.push(`${name}: differs between tools; kept as ${groups.map((g) => g.name).join(", ")}`);
    for (const g of groups) {
      const ex = extractSecrets(g.name, g.raw);
      for (const x of ex.secrets) out.secrets.push({ ref: x.ref, value: x.value, from: `${g.tools[0]} ${x.location}` });
      taken.add(g.name);
      out.servers.push({ ...ex.spec, name: g.name, targets: g.tools, enabled: true });
    }
  }
  return out;
}
