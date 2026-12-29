// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import type { ServerSpec } from "./types";

export type Severity = "high" | "medium" | "low";

export interface Risk {
  server: string;
  severity: Severity;
  message: string;
}

interface Rule {
  test: (s: ServerSpec, text: string) => boolean;
  severity: Severity;
  message: string;
}

/** Package or image name plus its arguments, lower-cased, for pattern checks. */
function describe(s: ServerSpec): string {
  return [s.command, ...(s.args ?? []), s.url].filter(Boolean).join(" ").toLowerCase();
}

const PKG_RUNNERS = new Set(["npx", "pnpx", "bunx", "uvx", "pipx"]);

/** The package a runner like `npx -y pkg` starts, if any. */
export function runnerPackage(s: ServerSpec): string | undefined {
  const cmd = (s.command ?? "").split(/[\\/]/).pop()?.replace(/\.(cmd|exe)$/i, "") ?? "";
  if (!PKG_RUNNERS.has(cmd)) return undefined;
  return (s.args ?? []).find((a) => !a.startsWith("-"));
}

function unpinned(pkg: string): boolean {
  if (/==\d/.test(pkg)) return false; // uvx / pipx pin
  const at = pkg.lastIndexOf("@");
  if (at <= 0) return true; // "pkg" or "@scope/pkg" with no version
  const v = pkg.slice(at + 1);
  return v === "latest" || v === "" || v === "*";
}

const RULES: Rule[] = [
  { test: (_s, t) => /(server-shell|shell-mcp|mcp-shell|terminal|desktop-commander|mcp-server-commands|\bexec\b|ssh-mcp|mcp-ssh)/.test(t), severity: "high", message: "can run any shell command as you" },
  { test: (s, t) => /server-filesystem|filesystem/.test(t) && (s.args ?? []).some((a) => a === "/" || a === "~" || /^[A-Za-z]:\\?$/.test(a) || /^\/(Users|home)\/[^/]+\/?$/.test(a)), severity: "high", message: "has file access to your whole disk or home folder; give it one project folder" },
  { test: (_s, t) => /(puppeteer|playwright|browser-?use|chrome-devtools|browserbase|computer-use)/.test(t), severity: "medium", message: "drives a browser, so it can act on sites you are signed in to" },
  { test: (_s, t) => /(postgres|mysql|mariadb|sqlite|mongo|redis|supabase|neon|planetscale|bigquery|snowflake)/.test(t), severity: "medium", message: "can query and possibly change a database; use a read-only account where you can" },
  { test: (_s, t) => /(server-github|github-mcp|gitlab|bitbucket)/.test(t), severity: "medium", message: "can push, merge or close issues with your token; use a fine-grained, repo-scoped token" },
  { test: (_s, t) => /(aws|gcloud|azure|kubernetes|kubectl|terraform|cloudflare|vercel)/.test(t), severity: "medium", message: "can change cloud infrastructure; use a scoped, read-only role for agents" },
  { test: (_s, t) => /(gmail|slack|email|smtp|twilio|discord|telegram)/.test(t), severity: "medium", message: "can send messages as you" },
  { test: (s) => !!s.url && /^http:\/\//i.test(s.url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(s.url), severity: "medium", message: "remote server over plain http; keys travel unencrypted" },
  { test: (s) => { const p = runnerPackage(s); return !!p && unpinned(p); }, severity: "low", message: "package version is not pinned, so a new release runs without review; pin an exact version" },
];

export interface RiskOptions {
  /** Unattended agent loops exist on this machine (for example Lamplighter is installed). */
  unattended?: boolean;
}

/** Warns about servers that expose powerful tools, most of all to agents that run while nobody watches. */
export function assess(name: string, s: ServerSpec, opts: RiskOptions = {}): Risk[] {
  const text = describe(s);
  const out: Risk[] = [];
  for (const r of RULES) {
    if (!r.test(s, text)) continue;
    const loop = opts.unattended && r.severity !== "low" ? " Unattended agent loops on this machine can reach it; turn it off for those loops or require approval." : "";
    out.push({ server: name, severity: r.severity, message: `${r.message}.${loop}` });
  }
  return out;
}
