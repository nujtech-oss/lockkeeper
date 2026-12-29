// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { assess, runnerPackage } from "../src/core/risk";

describe("risk", () => {
  it("flags whole-disk filesystem access as high", () => {
    const r = assess("fs", { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem@2.4.1", "/"] });
    expect(r).toEqual([expect.objectContaining({ severity: "high" })]);
    expect(assess("fs", { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem@2.4.1", "/Users/me/proj"] })).toEqual([]);
  });
  it("flags unpinned packages, but not pinned ones", () => {
    expect(assess("x", { transport: "stdio", command: "npx", args: ["-y", "@scope/thing"] })[0]?.severity).toBe("low");
    expect(assess("x", { transport: "stdio", command: "npx", args: ["-y", "thing@latest"] })[0]?.severity).toBe("low");
    expect(assess("x", { transport: "stdio", command: "npx", args: ["-y", "@scope/thing@1.2.3"] })).toEqual([]);
    expect(assess("x", { transport: "stdio", command: "uvx", args: ["thing==1.0"] })).toEqual([]);
    expect(runnerPackage({ transport: "stdio", command: "C:\\node\\npx.cmd", args: ["-y", "a"] })).toBe("a");
  });
  it("adds the unattended-loop note for real risks only", () => {
    const r = assess("sh", { transport: "stdio", command: "npx", args: ["-y", "desktop-commander@1.0.0"] }, { unattended: true });
    expect(r[0]?.message).toMatch(/Unattended agent loops/);
  });
  it("flags plain http remote servers but not localhost", () => {
    expect(assess("r", { transport: "http", url: "http://mcp.example.com" })[0]?.message).toMatch(/plain http/);
    expect(assess("r", { transport: "http", url: "http://localhost:3000/mcp" })).toEqual([]);
  });
});
