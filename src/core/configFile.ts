// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (e) {
    // Only a file that is not there counts as empty. One that can't be read must never be written over.
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new Error(`cannot read ${file} (${code ?? (e as Error).message})`);
  }
}

export function parseConfig(text: string, format: "json" | "toml"): { data: Record<string, unknown>; error?: string } {
  if (!text.trim()) return { data: {} };
  if (format === "toml") {
    try {
      return { data: parseToml(text) as Record<string, unknown> };
    } catch (e) {
      return { data: {}, error: (e as Error).message.split("\n")[0] };
    }
  }
  const errors: ParseError[] = [];
  const data = parseJsonc(text, errors, { allowTrailingComma: true }) as unknown;
  if (errors.length || !data || typeof data !== "object" || Array.isArray(data)) return { data: {}, error: "not a valid JSON object" };
  return { data: data as Record<string, unknown> };
}

export function getPath(data: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  let cur: unknown = data;
  for (const k of keys) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined;
  return cur && typeof cur === "object" && !Array.isArray(cur) ? (cur as Record<string, unknown>) : {};
}

/**
 * Sets or removes entries in a JSON or JSONC file's server map, keeping comments, key order and
 * everything else in the file as it was. `value: undefined` removes the entry.
 */
export function editJson(text: string, root: string[], changes: Array<{ name: string; value: unknown }>): string {
  let out = text.trim() ? text : "{}\n";
  const indent = /\n(\t| +)"/.exec(out)?.[1] ?? "  ";
  const fmt = { formattingOptions: { insertSpaces: !indent.startsWith("\t"), tabSize: indent.startsWith("\t") ? 1 : indent.length, eol: out.includes("\r\n") ? "\r\n" : "\n" } };
  for (const c of changes) out = applyEdits(out, modify(out, [...root, c.name], c.value, fmt));
  return out.endsWith("\n") ? out : `${out}\n`;
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
function tomlKey(k: string): string {
  return BARE_KEY.test(k) ? k : JSON.stringify(k);
}

/**
 * Sets or removes `[mcp_servers.<name>]` tables in a TOML file by editing the text, so comments
 * and everything outside those tables stay as they were. Sub-tables like `[mcp_servers.x.env]` go with
 * their parent.
 */
export function editToml(text: string, root: string[], changes: Array<{ name: string; value: Record<string, unknown> | undefined }>): string {
  const prefix = root.map(tomlKey).join(".");
  const names = new Set(changes.map((c) => c.name));
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  // Comments and blank lines at the end of a removed table belong to whatever comes next.
  let tail: string[] = [];
  const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/;
  for (const line of lines) {
    const h = header.exec(line);
    if (h) {
      const key = (h[1] as string).replace(/\s*\.\s*/g, ".").replace(/(["'])([A-Za-z0-9_-]+)\1/g, "$2");
      skipping = [...names].some((n) => key === `${prefix}.${tomlKey(n)}` || key.startsWith(`${prefix}.${tomlKey(n)}.`));
    }
    if (skipping) {
      if (/^\s*(#.*)?$/.test(line)) tail.push(line);
      else tail = [];
      continue;
    }
    kept.push(...tail.splice(0), line);
  }
  if (tail.some((l) => l.trim())) kept.push(...tail);
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  let out = kept.join("\n");
  for (const c of changes) {
    if (!c.value) continue;
    const body = stringifyToml({ [root[0] as string]: { [c.name]: c.value } }).trim();
    out += `${out ? "\n\n" : ""}${body}`;
  }
  return `${out}\n`.replace(/\n/g, text.includes("\r\n") ? "\r\n" : "\n");
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
  return v;
}

/**
 * Edits a config and checks the result: it must still parse, hold the changes, and hold everything else
 * unchanged. Otherwise nothing is written, whatever unusual way the file was laid out in.
 */
export function editConfig(text: string, format: "json" | "toml", root: string[], changes: Array<{ name: string; value: Record<string, unknown> | undefined }>): string {
  const before = parseConfig(text, format);
  if (before.error) throw new Error(before.error);
  const next = format === "toml" ? editToml(text, root, changes) : editJson(text, root, changes);
  const after = parseConfig(next, format);
  const want = parseConfig(text, format).data;
  let at = want;
  for (const k of root) at = (at[k] ??= {}) as Record<string, unknown>;
  for (const c of changes) {
    if (c.value) at[c.name] = c.value;
    else delete at[c.name];
  }
  // A map that ends up empty may be left out, as TOML does.
  const same = (d: Record<string, unknown>) => JSON.stringify(sorted(Object.keys(getPath(d, root)).length ? d : Object.fromEntries(Object.entries(d).filter(([k]) => k !== root[0]))));
  if (after.error || same(after.data) !== same(want)) throw new Error("this file is laid out in a way Lockkeeper can't edit safely, so it was left as it is");
  return next;
}

/** Writes through a temp file and rename, so a tool never reads a half-written config. */
export async function atomicWrite(file: string, text: string, newMode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Dotfiles are often links into a repo: write the file they point at and keep the link.
  file = await fs.realpath(file).catch(() => file);
  let mode = newMode;
  try {
    mode = (await fs.stat(file)).mode & 0o777;
  } catch {
    /* new file */
  }
  const tmp = `${file}.lockkeeper-${process.pid}.tmp`;
  await fs.writeFile(tmp, text, { mode });
  await fs.rename(tmp, file);
}
