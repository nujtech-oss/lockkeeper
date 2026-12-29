// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { childEnv, parseRunArgs, resolveRun } from "../src/core/launcher";

describe("launcher", () => {
  it("parses env flags and the command after --", () => {
    expect(parseRunArgs(["--env", "A={{secret:a}}", "--env", "B=x=y", "--", "npx", "-y", "pkg", "--", "z"])).toEqual({ env: [["A", "{{secret:a}}"], ["B", "x=y"]], command: "npx", args: ["-y", "pkg", "--", "z"] });
  });
  it("rejects malformed arguments", () => {
    expect(() => parseRunArgs(["--env", "novalue", "--", "x"])).toThrow(/KEY=value/);
    expect(() => parseRunArgs(["--env", "A=1"])).toThrow(/nothing to run/);
    expect(() => parseRunArgs(["oops", "--", "x"])).toThrow(/unexpected/);
  });
  it("resolves secrets in env and args", async () => {
    const r = await resolveRun(parseRunArgs(["--env", "T={{secret:t}}", "--", "srv", "--key={{secret:t}}"]), async () => "v");
    expect(r).toEqual({ env: { T: "v" }, command: "srv", args: ["--key=v"] });
  });
  it("adds the launcher's Node folder to a short GUI PATH, after the user's own entries", () => {
    const e = childEnv({ PATH: "/usr/bin:/bin", HOME: "/h" }, { T: "v" }, "/opt/node/bin", "darwin");
    expect(e).toEqual({ PATH: "/usr/bin:/bin:/opt/node/bin", HOME: "/h", T: "v" });
  });
  it("leaves PATH alone when the Node folder is already on it, and copes with no PATH", () => {
    expect(childEnv({ PATH: "/opt/node/bin:/usr/bin" }, {}, "/opt/node/bin", "linux").PATH).toBe("/opt/node/bin:/usr/bin");
    expect(childEnv({}, {}, "/opt/node/bin", "darwin").PATH).toBe("/opt/node/bin");
  });
  it("keeps Windows' Path key and separator", () => {
    const e = childEnv({ Path: "C:\\Windows" }, {}, "C:\\Program Files\\nodejs", "win32");
    expect(e.Path).toBe("C:\\Windows;C:\\Program Files\\nodejs");
    expect(e.PATH).toBeUndefined();
  });
});
