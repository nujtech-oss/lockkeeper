// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Context } from "../src/core/types";

export async function tempHome(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "lockkeeper-test-"));
}

export function testContext(home: string): Context {
  return {
    home,
    platform: "linux",
    env: { XDG_CONFIG_HOME: path.join(home, ".config") },
    nodePath: "/usr/local/bin/node",
    launcherPath: path.join(home, ".nujtech", "lockkeeper", "lockkeeper.js"),
  };
}

export async function write(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

export const GH = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
export const LIN = "lin_api_abcdefghijklmnopqrstuvwxyz";
