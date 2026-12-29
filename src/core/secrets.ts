// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import type { ServerSpec } from "./types";

/**
 * Secret templates. The source list uses `${secret:ref}`. Configs written for AI tools use
 * `{{secret:ref}}`, because Claude Code, Cursor and VS Code each expand `${...}` themselves.
 */
const TEMPLATE = /\$\{secret:([A-Za-z0-9_.\/-]+)\}|\{\{secret:([A-Za-z0-9_.\/-]+)\}\}/g;
export const REF_PATTERN = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;

export function secretRefs(value: string): string[] {
  return [...value.matchAll(TEMPLATE)].map((m) => (m[1] ?? m[2]) as string);
}

export function hasSecret(value: string | undefined): boolean {
  return !!value && secretRefs(value).length > 0;
}

/** `${secret:x}` to `{{secret:x}}`, for values handed to a tool's config. */
export function toLauncherTemplate(value: string): string {
  return value.replace(TEMPLATE, (_m, a: string | undefined, b: string | undefined) => `{{secret:${a ?? b}}}`);
}

/** `{{secret:x}}` back to `${secret:x}`, for reading Lockkeeper-written entries. */
export function toSourceTemplate(value: string): string {
  return value.replace(TEMPLATE, (_m, a: string | undefined, b: string | undefined) => `\${secret:${a ?? b}}`);
}

export async function resolveTemplate(value: string, lookup: (ref: string) => Promise<string | undefined>): Promise<string> {
  const refs = [...new Set(secretRefs(value))];
  const found = new Map<string, string>();
  for (const ref of refs) {
    const v = await lookup(ref);
    if (v === undefined) throw new MissingSecretError(ref);
    found.set(ref, v);
  }
  return value.replace(TEMPLATE, (_m, a: string | undefined, b: string | undefined) => found.get((a ?? b) as string) as string);
}

export class MissingSecretError extends Error {
  constructor(readonly ref: string) {
    super(`secret "${ref}" is not in the keychain. Add it with: lockkeeper set ${ref}`);
  }
}

/** All secret refs a spec uses. */
export function specRefs(spec: ServerSpec): string[] {
  const vals = [spec.command, spec.url, spec.cwd, ...(spec.args ?? []), ...Object.values(spec.env ?? {}), ...Object.values(spec.headers ?? {})];
  return [...new Set(vals.flatMap((v) => (v ? secretRefs(v) : [])))];
}

// ---------- detection of plain-text secrets

const SECRET_NAME = /(token|secret|passw(or)?d|passwd|passphrase|(^|[_-])(pass|pwd|key|dsn|cookie)$|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?key|signing[_-]?key|credential|bearer|authorization|conn(ection)?[_-]?str(ing)?$|(^|[_-])(auth|pat)$)/i;
const PASSWORD_NAME = /(passw(or)?d|passwd|passphrase|(^|[_-])(pass|pwd)$)/i;
const NOT_SECRET_NAME = /((_|-)(url|uri|host|path|dir|file|endpoint|region|id|name|type|mode|version|header|env_var|expiry|expires|ttl|limit|count|budget)$|(^|[_-])public[_-]?key$|(max|min|num)[_-]?.*tokens$)/i;
/** Settings that people write under a name like TOKEN or AUTH. */
const PLAIN_WORD = /^(true|false|yes|no|on|off|none|null|auto|default|bearer|basic|oauth2?|env|header|\d+)$/i;
const PATH_VALUE = /^(~[\\/]|\.\.?[\\/]|[A-Za-z]:[\\/]|\/(Users|home|etc|var|opt|usr|tmp|run|private|mnt|root|srv|app|data|secrets?|workspaces?|Applications|Library)\/)/;

const KNOWN_VALUE: Array<[RegExp, string]> = [
  [/^gh[pousr]_[A-Za-z0-9]{20,}$/, "GitHub token"],
  [/^github_pat_[A-Za-z0-9_]{30,}$/, "GitHub fine-grained token"],
  [/^glpat-[A-Za-z0-9_-]{16,}$/, "GitLab token"],
  [/^sk-ant-[A-Za-z0-9_-]{20,}$/, "Anthropic API key"],
  [/^sk-(proj-)?[A-Za-z0-9_-]{20,}$/, "OpenAI-style API key"],
  [/^xox[abposr]-[A-Za-z0-9-]{10,}$/, "Slack token"],
  [/^(AKIA|ASIA)[0-9A-Z]{16}$/, "AWS access key id"],
  [/^AIza[0-9A-Za-z_-]{35}$/, "Google API key"],
  [/^ya29\.[0-9A-Za-z_-]{20,}$/, "Google OAuth token"],
  [/^(sk|rk)_live_[0-9A-Za-z]{16,}$/, "Stripe key"],
  [/^lin_api_[0-9A-Za-z]{20,}$/, "Linear API key"],
  [/^ntn_[0-9A-Za-z]{20,}$|^secret_[0-9A-Za-z]{30,}$/, "Notion token"],
  [/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/, "JWT"],
  [/^(sk|rk)_test_[0-9A-Za-z]{16,}$/, "Stripe test key"],
  [/^hf_[A-Za-z0-9]{30,}$/, "Hugging Face token"],
  [/^npm_[A-Za-z0-9]{30,}$/, "npm token"],
  [/^(gsk_|pplx-|tvly-|sbp_|figd_|dop_v1_|shpat_|ATATT3)[A-Za-z0-9_=-]{20,}$/, "API key"],
  [/^SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/, "SendGrid key"],
];

/** True for values that point somewhere else instead of holding a secret: `${VAR}`, `${env:X}`, `${input:x}`, `$VAR`. */
export function isReference(value: string): boolean {
  return /^\s*(Bearer\s+|Basic\s+|Token\s+)?(\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|\{\{secret:[^}]+\}\})\s*$/i.test(value) || hasSecret(value);
}

function knownValue(value: string): string | undefined {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return "private key";
  if (/^https:\/\/hooks\.slack\.com\/(services|workflows)\/\S+/.test(value)) return "Slack webhook";
  // A token can sit inside a longer value, such as a JSON list of headers.
  for (const piece of value.split(/["'`\s,;:=&?#{}()[\]<>@/\\]+/)) for (const [re, label] of KNOWN_VALUE) if (re.test(piece)) return label;
  return undefined;
}

/** `postgresql://user:password@host/db` and `Server=...;Password=...`: the most common key in MCP configs. */
function connectionString(value: string): string | undefined {
  const url = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:([^\s@]+)@/i.exec(value);
  if (url && !isReference(url[1] as string)) return "URL with a password";
  const pair = /(?:^|[;\s])(?:password|pwd)\s*=\s*([^;\s]+)/i.exec(value);
  if (pair && !isReference(pair[1] as string)) return "connection string with a password";
  return undefined;
}

/** A key inside a JSON value, e.g. `{"Authorization":"Bearer ..."}`. */
function jsonReason(value: string): string | undefined {
  if (!/^[{[]/.test(value)) return undefined;
  const walk = (v: unknown, k: string): string | undefined => {
    if (typeof v === "string") return secretReason(k, v);
    if (v && typeof v === "object") for (const [key, x] of Object.entries(v)) {
      const r = walk(x, Array.isArray(v) ? k : key);
      if (r) return r;
    }
    return undefined;
  };
  try {
    return walk(JSON.parse(value), "");
  } catch {
    return undefined;
  }
}

/** Why a value looks like a secret, or undefined. `key` is the env var, header or flag name it sits under. */
export function secretReason(key: string, value: string): string | undefined {
  const v = value.trim();
  if (!v || isReference(v)) return undefined;
  const special = knownValue(v) ?? connectionString(v) ?? jsonReason(v);
  if (special) return special;
  if (/^authorization$/i.test(key) && /^(Bearer|Token|Basic)\s+\S+$/i.test(v)) return "Authorization header";
  const k = key.replace(/^-+/, "").replace(/([a-z])([A-Z])/g, "$1_$2");
  if (!SECRET_NAME.test(k) || NOT_SECRET_NAME.test(k)) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || PATH_VALUE.test(v)) return undefined;
  if (PASSWORD_NAME.test(k) ? /^(true|false)$/i.test(v) : v.length < 4 || PLAIN_WORD.test(v)) return undefined;
  return `value of ${key.replace(/^-+/, "")}`;
}

export function mask(value: string): string {
  const v = value.replace(/^(Bearer|Token|Basic)\s+/i, "");
  return v.length <= 8 ? "****" : `${v.slice(0, 4)}…(${v.length} chars)`;
}

/** URL query parameters whose names look like secrets. */
const URL_SECRET_PARAM = /^(sig|signature|code)$/i;

export interface Extracted {
  /** The spec with secrets replaced by `${secret:ref}`. */
  spec: ServerSpec;
  secrets: Array<{ ref: string; value: string; location: string; reason: string }>;
}

export function refName(server: string, key: string): string {
  const clean = (s: string) => s.replace(/^-+/, "").replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "") || "secret";
  return `${clean(server)}/${clean(key)}`;
}

/** Find plain-text secrets in a spec and swap each for a `${secret:ref}` template. */
export function extractSecrets(server: string, spec: ServerSpec): Extracted {
  const out: Extracted = { spec: structuredClone(spec), secrets: [] };
  const take = (key: string, value: string, location: string, reason: string): string => {
    const prefix = /^(Bearer|Token|Basic)\s+/i.exec(value)?.[0] ?? "";
    let ref = refName(server, key);
    for (let i = 2; out.secrets.some((x) => x.ref === ref); i++) ref = `${refName(server, key)}-${i}`;
    out.secrets.push({ ref, value: value.slice(prefix.length), location, reason });
    return `${prefix}\${secret:${ref}}`;
  };
  for (const [k, v] of Object.entries(out.spec.env ?? {})) {
    const r = secretReason(k, v);
    if (r) (out.spec.env as Record<string, string>)[k] = take(k, v, `env.${k}`, r);
  }
  for (const [k, v] of Object.entries(out.spec.headers ?? {})) {
    const r = secretReason(k, v);
    if (r) (out.spec.headers as Record<string, string>)[k] = take(k, v, `headers.${k}`, r);
  }
  /** Keys in a web address: in its parameters, its user and password, or a long random part of its path. */
  const lockUrl = (text: string, at: string): string => {
    const [, base = "", query = "", hash = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(text) ?? [text, text];
    const main = base
      .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:)([^/\s@]+)(?=@)/i, (m, head: string, pw: string) => (isReference(pw) ? m : `${head}${take("password", pw, `${at} password`, "password in the address")}`))
      .replace(/(\/)([A-Za-z0-9_=-]{24,})(?=\/|$)/g, (m, slash: string, part: string) => (/[a-z]/.test(part) && /[A-Z]/.test(part) && /\d/.test(part) ? `${slash}${take("url", part, `${at} path`, "random part of the address")}` : m));
    // Values stay as they are written, percent signs included, because they go back into the address.
    const q = query.replace(/([?&])([^=&]+)=([^&]*)/g, (m, sep: string, k: string, v: string) => {
      const reason = !isReference(v) && v.length >= 4 && URL_SECRET_PARAM.test(k) ? "signature" : secretReason(k, v);
      return reason ? `${sep}${k}=${take(k, v, `${at}?${k}`, `URL parameter ${k}`)}` : m;
    });
    return main + q + hash;
  };
  /** One argument: `value`, `NAME=value` (docker -e), `Name: value` (--header) or a web address. */
  const lockArg = (flag: string, a: string, at: string, fallback: string): string => {
    if (/^https?:\/\//i.test(a)) return lockUrl(a, at);
    const pair = /^([A-Za-z_][A-Za-z0-9_-]*)(=|:\s*)(?!\/\/)(.+)$/s.exec(a);
    if (pair && !connectionString(a)) {
      const [, name = "", sep = "", v = ""] = pair;
      const r = secretReason(name, v);
      if (r) return `${name}${sep}${take(name, v, at, r)}`;
    }
    const r = secretReason(flag, a);
    return r ? take(flag || fallback, a, at, r) : a;
  };
  const args = out.spec.args ?? [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const eq = /^(--?[A-Za-z0-9_-]+)=(.+)$/s.exec(a);
    if (eq) args[i] = `${eq[1]}=${lockArg(eq[1] as string, eq[2] as string, `args[${i}]`, `arg${i}`)}`;
    else if (!a.startsWith("-") || /^-----BEGIN/.test(a)) {
      const prev = i > 0 ? (args[i - 1] as string) : "";
      args[i] = lockArg(/^--?[A-Za-z0-9_-]+$/.test(prev) ? prev : "", a, `args[${i}]`, `arg${i}`);
    }
  }
  if (out.spec.url) out.spec.url = lockUrl(out.spec.url, "url");
  return out;
}

/** Settings that stay readable in mcp.yaml, for the person to check. Detection goes by names and known shapes. */
export function plainSettings(spec: ServerSpec): string[] {
  const names = (o: Record<string, string> | undefined, what: string) => Object.entries(o ?? {}).filter(([, v]) => v.trim() && !isReference(v)).map(([k]) => `${what} ${k}`);
  return [...names(spec.env, "env"), ...names(spec.headers, "header")];
}
