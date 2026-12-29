// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { resolveTemplate } from "./secrets";

export interface RunArgs {
  env: Array<[string, string]>;
  command: string;
  args: string[];
}

/** Parses `run [--env KEY=template]... -- command args...`. */
export function parseRunArgs(argv: string[]): RunArgs {
  const env: Array<[string, string]> = [];
  let i = 0;
  for (; i < argv.length && argv[i] !== "--"; i++) {
    if (argv[i] !== "--env") throw new Error(`unexpected argument "${argv[i]}"; expected --env KEY=value or --`);
    const kv = argv[++i] ?? "";
    const eq = kv.indexOf("=");
    if (eq <= 0) throw new Error(`--env needs KEY=value, got "${kv}"`);
    env.push([kv.slice(0, eq), kv.slice(eq + 1)]);
  }
  const rest = argv.slice(i + 1);
  if (!rest.length) throw new Error("nothing to run: put the server command after --");
  return { env, command: rest[0] as string, args: rest.slice(1) };
}

export async function resolveRun(r: RunArgs, lookup: (ref: string) => Promise<string | undefined>): Promise<{ env: Record<string, string>; command: string; args: string[] }> {
  const env: Record<string, string> = {};
  for (const [k, v] of r.env) env[k] = await resolveTemplate(v, lookup);
  return { env, command: await resolveTemplate(r.command, lookup), args: await Promise.all(r.args.map((a) => resolveTemplate(a, lookup))) };
}

/** Finds `npx` as `npx.cmd` and similar on Windows, where spawn does not search PATHEXT. */
export function windowsCommand(cmd: string, envPath: string, pathext: string): string {
  if (path.extname(cmd)) return cmd;
  const exts = pathext.split(";").filter(Boolean);
  const dirs = path.isAbsolute(cmd) ? [""] : envPath.split(";").filter(Boolean);
  for (const d of dirs) for (const e of exts) {
    const p = d ? path.join(d, cmd + e.toLowerCase()) : cmd + e.toLowerCase();
    if (existsSync(p)) return p;
  }
  return cmd;
}

function cmdQuote(a: string): string {
  return /^[A-Za-z0-9_\-.\/:\\=@]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`;
}

/**
 * The server's environment: ours, the resolved secrets, and the launcher's own Node folder at the end
 * of PATH. GUI apps started from the Dock (Claude Desktop, Cursor) give servers a short PATH such as
 * /usr/bin:/bin, so a server entry that says `node` or `npx` would not be found. The launcher itself
 * runs on an absolute Node path, so its folder holds a working `node` and usually `npx`.
 */
export function childEnv(base: NodeJS.ProcessEnv, secrets: Record<string, string>, nodeDir: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...secrets };
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const sep = platform === "win32" ? ";" : ":";
  const parts = (env[key] ?? "").split(sep).filter(Boolean);
  const same = (a: string) => (platform === "win32" ? a.toLowerCase() === nodeDir.toLowerCase() : a === nodeDir);
  if (nodeDir && !parts.some(same)) parts.push(nodeDir);
  env[key] = parts.join(sep);
  return env;
}

/** Starts the real server with secrets in its environment, wired to our stdio. Resolves to its exit code. */
export function launch(command: string, args: string[], env: Record<string, string>): Promise<number> {
  const fullEnv = childEnv(process.env, env, path.dirname(process.execPath));
  let cmd = command;
  let argv = args;
  let verbatim = false;
  if (process.platform === "win32") {
    cmd = windowsCommand(command, fullEnv.PATH ?? fullEnv.Path ?? "", fullEnv.PATHEXT ?? ".COM;.EXE;.BAT;.CMD");
    if (/\.(cmd|bat)$/i.test(cmd)) {
      argv = ["/d", "/s", "/c", `"${[cmd, ...args].map(cmdQuote).join(" ")}"`];
      cmd = fullEnv.ComSpec ?? "cmd.exe";
      verbatim = true;
    }
  }
  return new Promise((resolve) => {
    const child = spawn(cmd, argv, { stdio: "inherit", env: fullEnv, windowsHide: true, windowsVerbatimArguments: verbatim });
    const forward = (sig: NodeJS.Signals) => () => child.kill(sig);
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as NodeJS.Signals[]) process.on(s, forward(s));
    child.on("error", (e) => {
      process.stderr.write(`Lockkeeper: could not start ${command}: ${e.message}\n`);
      resolve(127);
    });
    child.on("exit", (code, sig) => resolve(code ?? (sig ? 128 : 1)));
  });
}
