// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { stableNode } from "../src/core/context";
import type { Exec } from "../src/core/exec";
import { findNode } from "../src/core/node";

describe("stableNode", () => {
  const links: Record<string, string> = { "/opt/homebrew/opt/node/bin/node": "/opt/homebrew/Cellar/node/24.1.0/bin/node", "/h/fnm/aliases/default/bin/node": "/h/fnm/node-versions/v22.1.0/installation/bin/node" };
  const real = (p: string) => links[p] ?? p;
  it("uses the fixed link next to a versioned folder", () => {
    expect(stableNode("/opt/homebrew/Cellar/node/24.1.0/bin/node", real)).toBe("/opt/homebrew/opt/node/bin/node");
    expect(stableNode("/h/fnm/node-versions/v22.1.0/installation/bin/node", real)).toBe("/h/fnm/aliases/default/bin/node");
  });
  it("keeps the path when the link leads to another version, or there is none", () => {
    expect(stableNode("/h/fnm/node-versions/v20.0.0/installation/bin/node", real)).toBe("/h/fnm/node-versions/v20.0.0/installation/bin/node");
    expect(stableNode("/usr/local/bin/node", real)).toBe("/usr/local/bin/node");
  });
});

describe("findNode", () => {
  const nodes = (known: Record<string, string>, shell = ""): Exec => async (cmd, args) => {
    if (args[0] === "-ilc") return { code: 0, stdout: `welcome!\n${shell}\n`, stderr: "" };
    if (!known[cmd]) throw new Error("ENOENT");
    return { code: 0, stdout: `${known[cmd]}\n`, stderr: "" };
  };
  const base = { platform: "darwin" as const, env: { SHELL: "/bin/zsh" }, home: "/h" };
  it("skips a Node that is too old and asks the shell last", async () => {
    const run = nodes({ node: "18.0.0\n/usr/bin/node", "/h/.nvm/node": "22.1.0\n/h/.nvm/versions/node" }, "lk-node:/h/.nvm/node");
    expect(await findNode({ ...base, run })).toEqual({ version: "22.1.0", path: "/h/.nvm/versions/node" });
  });
  it("uses the configured Node or nothing", async () => {
    const run = nodes({ node: "22.0.0\n/real/node", "/my/node": "24.0.0\n/elsewhere/node" });
    expect((await findNode({ ...base, run, configured: "/my/node" }))?.path).toBe("/my/node");
    expect(await findNode({ ...base, run, configured: "/typo/node" })).toBeUndefined();
    expect(await findNode({ ...base, run: nodes({}) })).toBeUndefined();
  });
});
