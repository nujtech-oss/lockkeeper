// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { type Exec, exec } from "./exec";

export interface FoundNode {
  path: string;
  version: string;
}

/** Asks a Node where it really is. Version managers put a stand-in on PATH that only works in a terminal. */
async function probe(cmd: string, run: Exec): Promise<FoundNode | undefined> {
  try {
    const r = await run(cmd, ["-p", "process.versions.node + '\\n' + process.execPath"], undefined, 10_000);
    const [version, real] = r.stdout.trim().split(/\r?\n/);
    if (r.code !== 0 || !version || !real || Number(version.split(".")[0]) < 20) return undefined;
    return { path: real, version };
  } catch {
    return undefined;
  }
}

/**
 * The Node 20+ that tool configs should start Lockkeeper with. An editor opened from the Dock has a short
 * PATH, so after PATH this tries the usual folders and then the person's own shell, which loads nvm and fnm.
 */
export async function findNode(opts: { configured?: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string; run?: Exec }): Promise<FoundNode | undefined> {
  const run = opts.run ?? exec;
  if (opts.configured) {
    const n = await probe(opts.configured, run);
    return n && { ...n, path: opts.configured };
  }
  const usual =
    opts.platform === "win32"
      ? [path.win32.join(opts.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "node.exe")]
      : ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", `${opts.home}/.volta/bin/node`];
  for (const c of ["node", ...usual]) {
    const n = await probe(c, run);
    if (n) return n;
  }
  if (opts.platform === "win32") return undefined;
  // Marked, because a shell's start-up files may print anything.
  const r = await run(opts.env.SHELL || "/bin/sh", ["-ilc", 'echo "lk-node:$(command -v node)"'], undefined, 10_000).catch(() => undefined);
  const found = /^lk-node:(\/.+)$/m.exec(r?.stdout ?? "")?.[1];
  return found ? probe(found.trim(), run) : undefined;
}
