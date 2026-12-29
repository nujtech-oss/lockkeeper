// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { existsSync, realpathSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { stateDir } from "./keychain";
import type { Context } from "./types";

/**
 * A path to this Node that survives its next upgrade, since tool configs keep it. Homebrew and fnm run Node
 * from a folder named after its version and keep a fixed link next to it.
 */
export function stableNode(node: string, real: (p: string) => string | undefined = realPath): string {
  const brew = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(node);
  const fnm = /^(.*)\/node-versions\/v[^/]+\/installation\/bin\/node$/.exec(node);
  const link = brew ? `${brew[1]}/opt/${brew[2]}/bin/node` : fnm ? `${fnm[1]}/aliases/default/bin/node` : undefined;
  return link && real(link) === real(node) ? link : node;
}
function realPath(p: string): string | undefined {
  try {
    return existsSync(p) ? realpathSync(p) : undefined;
  } catch {
    return undefined;
  }
}

export function defaultContext(nodePath = process.execPath, env: NodeJS.ProcessEnv = process.env): Context {
  const home = env.LOCKKEEPER_TEST_HOME || os.homedir();
  return { home, platform: process.platform, env, nodePath: stableNode(nodePath), launcherPath: path.join(stateDir(home, env), "lockkeeper.js") };
}
