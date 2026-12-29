// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { hasSecret, toLauncherTemplate, toSourceTemplate } from "./secrets";
import { TOOLS } from "./tools";
import type { Context, ServerSpec, SourceServer, ToolId } from "./types";

export interface Rendered {
  /** The entry to write, or undefined when this tool cannot run the server. */
  entry: Record<string, unknown> | undefined;
  /** How the secret reaches the server, for the sync report. */
  via: "plain" | "launcher" | "bridge" | "headers-helper" | "skipped";
  /** Settings this tool cannot honour. Always shown to the user, never silently dropped. */
  unsupported: string[];
}

function splitEnv(env: Record<string, string> | undefined): { plain: Record<string, string>; secret: Record<string, string> } {
  const plain: Record<string, string> = {};
  const secret: Record<string, string> = {};
  for (const [k, v] of Object.entries(env ?? {})) (hasSecret(v) ? secret : plain)[k] = v;
  return { plain, secret };
}

function nonEmpty<T extends Record<string, unknown>>(o: T): T | undefined {
  return Object.keys(o).length ? o : undefined;
}

/** Drops undefined fields so rendered entries compare and hash the same way every time. */
function clean(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** Command name used in project-scope (portable) entries. Teammates install it with `npm i -g lockkeeper`. */
export const PORTABLE_COMMAND = "lockkeeper";

/**
 * Quotes a path for a helper command line only when it needs it. Claude Code runs `headersHelper`
 * through a shell; Codex documents `http_headers_helper` only as a "command" string. A path without
 * spaces or shell characters works the same whether or not a shell is used, so we quote as little
 * as possible and let `lockkeeper doctor` warn about paths that need quotes.
 */
export function quoteIfNeeded(p: string): string {
  return /^[A-Za-z0-9_\-.\/:\\@+=,]+$/.test(p) ? p : `"${p.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function helperCommand(ctx: Context, name: string): string {
  // Codex runs helpers with a cleared environment, so a custom source path must be on the command line.
  const source = ctx.env.LOCKKEEPER_SOURCE ? ` --source ${quoteIfNeeded(ctx.env.LOCKKEEPER_SOURCE)}` : "";
  return `${quoteIfNeeded(ctx.nodePath)} ${quoteIfNeeded(ctx.launcherPath)} headers ${name}${source}`;
}

/** True when the helper command line holds a path that only works if the tool runs it through a shell. */
export function helperNeedsShell(ctx: Context): boolean {
  return quoteIfNeeded(ctx.nodePath) !== ctx.nodePath || quoteIfNeeded(ctx.launcherPath) !== ctx.launcherPath;
}

function launcherStdio(tool: ToolId, ctx: Context, args: string[], env: Record<string, string> | undefined, cwd?: string): Record<string, unknown> {
  const t = TOOLS[tool];
  const [command, argv] = ctx.portable ? [PORTABLE_COMMAND, args] : [ctx.nodePath, [ctx.launcherPath, ...args]];
  return clean({ type: t.typeField ? "stdio" : undefined, command, args: argv, env: env && nonEmpty(env), cwd });
}

function bridgeArgs(s: ServerSpec): string[] {
  const out = ["bridge", "--url", toLauncherTemplate(s.url as string)];
  for (const [k, v] of Object.entries(s.headers ?? {})) out.push("--header", `${k}=${toLauncherTemplate(v)}`);
  return out;
}

/** Builds the native config entry for one server in one tool. */
export function render(server: SourceServer, tool: ToolId, ctx: Context): Rendered {
  const t = TOOLS[tool];
  const unsupported: string[] = [];
  if (server.transport === "stdio") {
    const { plain, secret } = splitEnv(server.env);
    const needsLauncher = Object.keys(secret).length > 0 || (server.args ?? []).some(hasSecret) || hasSecret(server.command) || hasSecret(server.cwd);
    if (!needsLauncher) {
      const entry = clean({ type: t.typeField ? "stdio" : undefined, command: server.command, args: server.args?.length ? server.args : undefined, env: nonEmpty(plain), cwd: server.cwd });
      return { entry, via: "plain", unsupported };
    }
    const args = ["run"];
    for (const [k, v] of Object.entries(secret)) args.push("--env", `${k}=${toLauncherTemplate(v)}`);
    args.push("--", toLauncherTemplate(server.command as string), ...(server.args ?? []).map(toLauncherTemplate));
    return { entry: launcherStdio(tool, ctx, args, plain, server.cwd), via: "launcher", unsupported };
  }

  // Remote servers. Project files are shared, so they never point at a helper by absolute path.
  const helperKind = ctx.portable ? undefined : t.headersHelper;
  const secretUrl = hasSecret(server.url);
  const headers = server.headers ?? {};
  const secretHeaders = Object.values(headers).some(hasSecret);
  if (server.transport === "sse") {
    if (!t.remote || secretUrl || (secretHeaders && helperKind !== "headersHelper")) {
      unsupported.push(`${t.label} cannot reach legacy SSE server "${server.name}" with keychain secrets; use its Streamable HTTP URL`);
      return { entry: undefined, via: "skipped", unsupported };
    }
  }
  if (!t.remote || secretUrl || (secretHeaders && !helperKind)) {
    // Run a local stdio bridge that adds the headers and forwards to the remote server.
    return { entry: launcherStdio(tool, ctx, bridgeArgs(server), undefined), via: "bridge", unsupported };
  }
  const staticHeaders = Object.fromEntries(Object.entries(headers).filter(([, v]) => !hasSecret(v)));
  const helper = secretHeaders ? helperCommand(ctx, server.name) : undefined;
  if (tool === "codex") {
    return {
      entry: clean({ url: server.url, http_headers: nonEmpty(staticHeaders), http_headers_helper: helper }),
      via: helper ? "headers-helper" : "plain",
      unsupported,
    };
  }
  const type = t.typeField ? (server.transport === "sse" ? "sse" : "http") : undefined;
  const entry = clean({ type, [t.urlKey]: server.url, headers: nonEmpty(staticHeaders), headersHelper: tool === "claude-code" ? helper : undefined });
  return { entry, via: helper ? "headers-helper" : "plain", unsupported };
}

// ---------- settings that belong to the tool

const MANAGED = new Set(["type", "command", "args", "env", "cwd", "url", "serverUrl", "headers", "http_headers", "headersHelper", "http_headers_helper"]);
/** Settings that mean something for one kind of server only, and that Codex refuses on the other. */
const REMOTE_ONLY = new Set(["oauth", "auth", "scopes", "oauth_resource", "bearer_token_env_var", "env_http_headers", "http_headers_helper_env_vars"]);
const LOCAL_ONLY = new Set(["envFile", "env_vars"]);

const fields = (raw: unknown) => (raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw as Record<string, unknown>) : []);

/** The fields of an entry that Lockkeeper writes. */
export function managedPart(raw: unknown): unknown {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? Object.fromEntries(fields(raw).filter(([k]) => MANAGED.has(k))) : raw;
}

/**
 * What the person set in the tool itself: switched off, allowed tools, timeouts, sign-in. Carried over to the
 * entry that takes its place, so a server that was off stays off.
 */
export function toolSettings(have: unknown, next: Record<string, unknown>): { keep: Record<string, unknown>; drop: string[] } {
  const wrong = next.command !== undefined ? REMOTE_ONLY : LOCAL_ONLY;
  const own = fields(have).filter(([k]) => !MANAGED.has(k));
  return { keep: Object.fromEntries(own.filter(([k]) => !wrong.has(k))), drop: own.map(([k]) => k).filter((k) => wrong.has(k)) };
}

// ---------- reading native entries back

function strMap(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x !== null && x !== undefined) out[k] = String(x);
  return out;
}
function strList(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.map((x) => String(x)) : undefined;
}

export interface Decoded {
  spec: ServerSpec;
  managed: boolean;
  notes: string[];
}

/** Reads a launcher's argument list back into a spec. */
function decodeLauncher(args: string[], env: Record<string, string> | undefined, cwd: string | undefined): ServerSpec | undefined {
  const mode = args[1];
  const rest = args.slice(2);
  if (mode === "run") {
    const outEnv: Record<string, string> = { ...(env ?? {}) };
    let i = 0;
    for (; i < rest.length && rest[i] !== "--"; i++) {
      if (rest[i] === "--env") {
        const kv = rest[++i] ?? "";
        const eq = kv.indexOf("=");
        if (eq > 0) outEnv[kv.slice(0, eq)] = toSourceTemplate(kv.slice(eq + 1));
      }
    }
    const cmd = rest.slice(i + 1).map(toSourceTemplate);
    return clean({ transport: "stdio", command: cmd[0], args: cmd.length > 1 ? cmd.slice(1) : undefined, env: nonEmpty(outEnv), cwd }) as unknown as ServerSpec;
  }
  if (mode === "bridge") {
    let url: string | undefined;
    const headers: Record<string, string> = {};
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--url") url = toSourceTemplate(rest[++i] ?? "");
      else if (rest[i] === "--header") {
        const kv = rest[++i] ?? "";
        const eq = kv.indexOf("=");
        if (eq > 0) headers[kv.slice(0, eq)] = toSourceTemplate(kv.slice(eq + 1));
      }
    }
    return clean({ transport: "http", url, headers: nonEmpty(headers) }) as unknown as ServerSpec;
  }
  return undefined;
}

export function isLauncherArgs(args: string[] | undefined): boolean {
  return !!args && /lockkeeper\.js$/i.test(args[0] ?? "") && (args[1] === "run" || args[1] === "bridge");
}

/** A project-scope entry: `lockkeeper run ...` or `lockkeeper bridge ...` through PATH. */
function isPortableLauncher(command: string | undefined, args: string[] | undefined): boolean {
  return !!command && /^lockkeeper(\.cmd|\.exe)?$/i.test(command) && !!args && (args[0] === "run" || args[0] === "bridge");
}

/** Normalises one native entry into a spec, decoding Lockkeeper-written entries. */
export function decode(tool: ToolId, raw: unknown): Decoded {
  const notes: string[] = [];
  const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const args = strList(e.args);
  const env = strMap(e.env);
  const cwd = typeof e.cwd === "string" ? e.cwd : undefined;
  if (isLauncherArgs(args)) {
    const spec = decodeLauncher(args as string[], env, cwd);
    if (spec) return { spec, managed: true, notes };
  }
  if (isPortableLauncher(typeof e.command === "string" ? e.command : undefined, args)) {
    const spec = decodeLauncher([PORTABLE_COMMAND, ...(args as string[])], env, cwd);
    if (spec) return { spec, managed: true, notes };
  }
  const url = typeof e.url === "string" ? e.url : typeof e.serverUrl === "string" ? e.serverUrl : undefined;
  const typ = typeof e.type === "string" ? e.type : undefined;
  if (typeof e.envFile === "string") notes.push(`reads env from ${e.envFile}`);
  if (Array.isArray(e.env_vars) && e.env_vars.length) notes.push(`forwards env vars ${e.env_vars.map((v) => (typeof v === "string" ? v : String((v as { name?: unknown }).name))).join(", ")}`);
  if (typeof e.bearer_token_env_var === "string") notes.push(`bearer token from $${e.bearer_token_env_var}`);
  if (e.env_http_headers) notes.push("headers from env vars (env_http_headers)");
  if (typeof e.oauth === "object" && e.oauth) notes.push("uses OAuth");
  const helper = typeof e.headersHelper === "string" ? e.headersHelper : typeof e.http_headers_helper === "string" ? e.http_headers_helper : undefined;
  const managedHelper = !!helper && /lockkeeper\.js"?\s+headers\s/i.test(helper);
  if (helper && !managedHelper) notes.push("headers from a helper command");
  if (url || typ === "http" || typ === "sse" || typ === "streamable-http") {
    const headers = strMap(e.headers) ?? strMap(e.http_headers);
    return { spec: clean({ transport: typ === "sse" ? "sse" : "http", url, headers }) as unknown as ServerSpec, managed: managedHelper, notes };
  }
  return {
    spec: clean({ transport: "stdio", command: typeof e.command === "string" ? e.command : undefined, args: args?.length ? args : undefined, env, cwd }) as unknown as ServerSpec,
    managed: false,
    notes,
  };
}
