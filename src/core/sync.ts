// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { atomicWrite, editConfig, getPath, parseConfig, readText } from "./configFile";
import { stateDir } from "./keychain";
import { decode, managedPart, render, toolSettings } from "./render";
import { extractSecrets } from "./secrets";
import { TOOLS } from "./tools";
import { ALL_TOOLS, type Context, type ServerSpec, type SourceServer, type ToolId } from "./types";

export type ActionKind = "add" | "update" | "replace" | "remove" | "unchanged" | "conflict" | "skip";

export interface Action {
  tool: ToolId;
  server: string;
  kind: ActionKind;
  /** Why, in one line, for the report. */
  detail: string;
  entry?: Record<string, unknown>;
}

export interface ToolPlan {
  tool: ToolId;
  file: string;
  /** `user`, or `project` for a project's shared files (`.mcp.json` and others). */
  scope: "user" | "project";
  /** Key of this file in state.json. */
  stateKey: string;
  installed: boolean;
  error?: string;
  actions: Action[];
  /** Servers in the tool's file that mcp.yaml does not manage. Left alone. */
  unmanaged: string[];
  unsupported: string[];
}

interface State {
  version: 1;
  /** User scope is keyed by tool id; project scope by `<tool>@<absolute file>`. */
  tools: Record<string, { file: string; servers: Record<string, string> } | undefined>;
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v;
}
/** Covers the fields Lockkeeper writes. Switching a server off in a tool is not a hand edit. */
export function entryHash(v: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(managedPart(v)))).digest("hex").slice(0, 16);
}

function statePath(ctx: Context): string {
  return path.join(stateDir(ctx.home, ctx.env), "state.json");
}
async function loadState(ctx: Context): Promise<State> {
  try {
    const s = JSON.parse((await readText(statePath(ctx))) ?? "") as State;
    return s && s.version === 1 ? s : { version: 1, tools: {} };
  } catch {
    return { version: 1, tools: {} };
  }
}
async function saveState(ctx: Context, s: State): Promise<void> {
  await fs.mkdir(path.dirname(statePath(ctx)), { recursive: true, mode: 0o700 });
  await fs.writeFile(statePath(ctx), JSON.stringify(s, null, 2));
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(
    () => true,
    () => false,
  );
}

/** A tool counts as installed when its config file or the folder that holds it exists. Lockkeeper never creates a tool's folder. */
export async function toolInstalled(file: string, marker = path.dirname(file)): Promise<boolean> {
  return (await exists(file)) || (await exists(marker));
}

function sameSpec(a: ServerSpec, b: ServerSpec): boolean {
  const norm = (s: ServerSpec) => canonical({ ...s, args: s.args?.length ? s.args : undefined, env: s.env && Object.keys(s.env).length ? s.env : undefined, headers: s.headers && Object.keys(s.headers).length ? s.headers : undefined });
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

function specOf(s: SourceServer): ServerSpec {
  const { name: _n, targets: _t, enabled: _e, ...spec } = s;
  return JSON.parse(JSON.stringify(spec)) as ServerSpec;
}

export interface PlanOptions {
  tools?: ToolId[];
  /** Overwrite entries edited by hand since the last sync. */
  force?: boolean;
  /**
   * Project folder: write its shared files (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`,
   * `.codex/config.toml`) instead of user scope. Entries hold secret names only and launch through
   * `lockkeeper` on PATH, so the files can be committed.
   */
  project?: string;
}

/** Tools that have a project-scope file. */
export const PROJECT_TOOLS: ToolId[] = ALL_TOOLS.filter((t) => !!TOOLS[t].projectFile);

/** Works out what `sync` would change in every tool, without writing anything. Also the drift report. */
export async function plan(ctx: Context, servers: SourceServer[], opts: PlanOptions = {}): Promise<ToolPlan[]> {
  const state = await loadState(ctx);
  const plans: ToolPlan[] = [];
  const project = opts.project ? path.resolve(opts.project) : undefined;
  const rctx: Context = project ? { ...ctx, portable: true } : ctx;
  for (const tool of opts.tools ?? (project ? PROJECT_TOOLS : ALL_TOOLS)) {
    const t = TOOLS[tool];
    if (project && !t.projectFile) continue;
    const file = project && t.projectFile ? t.projectFile(project) : t.userFile(ctx.home, ctx.platform, ctx.env);
    // A project file is written only when the tool's folder is already in the project (`.cursor/`,
    // `.vscode/`, `.codex/`); Claude Code's `.mcp.json` sits in the project root.
    const installed = project ? await toolInstalled(file) : await toolInstalled(file, t.marker?.(ctx.home, ctx.platform, ctx.env));
    const scope = project ? "project" : "user";
    const p: ToolPlan = { tool, file, scope, stateKey: project ? `${tool}@${file}` : tool, installed, actions: [], unmanaged: [], unsupported: [] };
    plans.push(p);
    if (!p.installed) continue;
    let text: string;
    try {
      text = (await readText(file)) ?? "";
    } catch (e) {
      p.error = (e as Error).message;
      continue;
    }
    const parsed = parseConfig(text, t.format);
    if (parsed.error) {
      p.error = `cannot read ${file}: ${parsed.error}`;
      continue;
    }
    const current = getPath(parsed.data, t.root);
    const prev = state.tools[p.stateKey]?.servers ?? {};
    const wanted = servers.filter((s) => s.enabled && s.targets.includes(tool));
    const wantedNames = new Set(wanted.map((s) => s.name));
    for (const s of wanted) {
      const r = render(s, tool, rctx);
      p.unsupported.push(...r.unsupported);
      if (!r.entry) {
        p.actions.push({ tool, server: s.name, kind: "skip", detail: r.unsupported.join("; ") });
        continue;
      }
      const via = r.via === "plain" ? "" : ` (secrets via ${r.via})`;
      const have = current[s.name];
      if (have === undefined) {
        p.actions.push({ tool, server: s.name, kind: "add", detail: `add${via}`, entry: r.entry });
        continue;
      }
      const own = toolSettings(have, r.entry);
      const entry = { ...r.entry, ...own.keep };
      const kept = Object.keys(own.keep);
      const keeps = (kept.length ? `, keeps ${kept.join(", ")}` : "") + (own.drop.length ? `, drops ${own.drop.join(", ")} (not usable with this kind of entry)` : "");
      const haveHash = entryHash(have);
      const wantHash = entryHash(r.entry);
      const editedByHand = prev[s.name] !== undefined && prev[s.name] !== haveHash;
      if (haveHash === wantHash || (await sameButNode(have, r.entry))) p.actions.push({ tool, server: s.name, kind: "unchanged", detail: "up to date", entry: have as Record<string, unknown> });
      else if (editedByHand && !opts.force) p.actions.push({ tool, server: s.name, kind: "conflict", detail: "edited by hand since the last sync; run with --force to overwrite, or copy the change into mcp.yaml" });
      else if (prev[s.name] !== undefined) p.actions.push({ tool, server: s.name, kind: "update", detail: `update${via}${keeps}`, entry });
      else {
        // An entry Lockkeeper has never written. Replace it only when it is the same server.
        const locked = extractSecrets(s.name, decode(tool, have).spec).spec;
        if (sameSpec(locked, specOf(s))) p.actions.push({ tool, server: s.name, kind: "replace", detail: `replace plain-text entry${via}${keeps}`, entry });
        else if (opts.force) p.actions.push({ tool, server: s.name, kind: "replace", detail: `replace a different server${via}`, entry: r.entry });
        else p.actions.push({ tool, server: s.name, kind: "conflict", detail: "a different server with this name is already in this tool; rename one, or run with --force" });
      }
    }
    for (const [name, hash] of Object.entries(prev)) {
      if (wantedNames.has(name) || current[name] === undefined) continue;
      if (entryHash(current[name]) === hash || opts.force) p.actions.push({ tool, server: name, kind: "remove", detail: "no longer in mcp.yaml for this tool" });
      else p.actions.push({ tool, server: name, kind: "conflict", detail: "removed from mcp.yaml but edited by hand here; left in place" });
    }
    p.unmanaged = Object.keys(current).filter((n) => !wantedNames.has(n) && prev[n] === undefined);
  }
  return plans;
}

/**
 * The same entry, started by another Node that still exists. The command line and the editor can each find a
 * different one, and neither should keep undoing the other.
 */
async function sameButNode(have: unknown, want: Record<string, unknown>): Promise<boolean> {
  const h = have as Record<string, unknown>;
  const node = /(^|[\\/])node(\.exe)?$/i;
  if (typeof h?.command !== "string" || typeof want.command !== "string" || !path.isAbsolute(h.command) || !node.test(h.command) || !node.test(want.command)) return false;
  return entryHash({ ...h, command: want.command }) === entryHash(want) && (await exists(h.command));
}

const KEEP_BACKUPS = 10;

/** Copies of tool configs from before each sync. They hold the keys those files had, in plain text. */
export async function listBackups(ctx: Context): Promise<string[]> {
  const dir = path.join(stateDir(ctx.home, ctx.env), "backups");
  const out: string[] = [];
  for (const d of await fs.readdir(dir).catch(() => [])) for (const f of await fs.readdir(path.join(dir, d)).catch(() => [])) out.push(path.join(dir, d, f));
  return out.sort();
}

async function backup(ctx: Context, folder: string, file: string, text: string): Promise<string> {
  const dir = path.join(stateDir(ctx.home, ctx.env), "backups", folder);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${path.basename(file)}`;
  await fs.writeFile(path.join(dir, name), text, { mode: 0o600 });
  const all = (await fs.readdir(dir)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) await fs.rm(path.join(dir, old), { force: true });
  return path.join(dir, name);
}

export interface ApplyResult {
  written: Array<{ tool: ToolId; file: string; backup?: string }>;
  /** Files left as they were, and why. */
  failed: Array<{ tool: ToolId; file: string; why: string }>;
}

/** Writes a plan. Conflicts and skipped servers are left alone. Each file is backed up first. */
export async function apply(ctx: Context, plans: ToolPlan[]): Promise<ApplyResult> {
  const state = await loadState(ctx);
  const result: ApplyResult = { written: [], failed: [] };
  for (const p of plans) {
    if (!p.installed || p.error) continue;
    const t = TOOLS[p.tool];
    const changes = p.actions.filter((a) => a.kind === "add" || a.kind === "update" || a.kind === "replace" || a.kind === "remove");
    const record = state.tools[p.stateKey] ?? { file: p.file, servers: {} };
    for (const a of p.actions) if (a.kind === "unchanged" && a.entry) record.servers[a.server] = entryHash(a.entry);
    if (changes.length) {
      // Read again right before writing: the tool may have changed its own file since the plan.
      const edits = changes.map((a) => ({ name: a.server, value: a.kind === "remove" ? undefined : a.entry }));
      let text: string;
      let next: string;
      try {
        text = (await readText(p.file)) ?? "";
        next = editConfig(text, t.format, t.root, edits);
      } catch (e) {
        result.failed.push({ tool: p.tool, file: p.file, why: (e as Error).message });
        continue;
      }
      const folder = p.scope === "project" ? `project-${p.tool}-${createHash("sha256").update(p.file).digest("hex").slice(0, 8)}` : p.tool;
      let bak: string | undefined;
      try {
        bak = text ? await backup(ctx, folder, p.file, text) : undefined;
        // A new project file is shared and holds no keys, so it gets ordinary permissions.
        await atomicWrite(p.file, next, p.scope === "project" ? 0o644 : 0o600);
      } catch (e) {
        // One read-only file must not stop the others, or lose track of what was already written.
        result.failed.push({ tool: p.tool, file: p.file, why: (e as Error).message });
        continue;
      }
      result.written.push({ tool: p.tool, file: p.file, backup: bak });
      for (const a of changes) {
        if (a.kind === "remove") delete record.servers[a.server];
        else record.servers[a.server] = entryHash(a.entry);
      }
    }
    record.file = p.file;
    state.tools[p.stateKey] = record;
  }
  await saveState(ctx, state);
  return result;
}

/** Copies the running CLI to the stable launcher path that tool configs point at. */
export async function installLauncher(ctx: Context, fromFile: string): Promise<boolean> {
  const src = await fs.readFile(fromFile);
  let same = false;
  try {
    same = (await fs.readFile(ctx.launcherPath)).equals(src);
  } catch {
    /* not installed yet */
  }
  if (same) return false;
  await fs.mkdir(path.dirname(ctx.launcherPath), { recursive: true, mode: 0o700 });
  await atomicWrite(ctx.launcherPath, src.toString("utf8"));
  await fs.chmod(ctx.launcherPath, 0o755);
  return true;
}
