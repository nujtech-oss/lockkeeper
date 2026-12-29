// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { addServers, parseSource } from "../src/core/source";
import { ALL_TOOLS } from "../src/core/types";
import { GH } from "./helpers";

describe("parseSource", () => {
  it("reads servers with defaults", () => {
    const r = parseSource(`version: 1\nservers:\n  gh:\n    command: npx\n    args: [-y, pkg@1.0.0]\n    env: { TOKEN: "\${secret:gh/TOKEN}" }\n  lin:\n    url: https://x/mcp\n    targets: [claude-code, codex]\n    enabled: false\n`);
    expect(r.errors).toEqual([]);
    expect(r.servers[0]).toMatchObject({ name: "gh", transport: "stdio", args: ["-y", "pkg@1.0.0"], targets: ALL_TOOLS, enabled: true });
    expect(r.servers[1]).toMatchObject({ name: "lin", transport: "http", targets: ["claude-code", "codex"], enabled: false });
  });
  it("warns on unknown keys and tools instead of applying them", () => {
    const r = parseSource(`servers:\n  a:\n    command: x\n    enviroment: { A: b }\n    targets: [cursor, zed]\nextra: 1\n`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(expect.arrayContaining([expect.stringContaining('unknown key "enviroment"'), expect.stringContaining('unknown tool "zed"'), expect.stringContaining('"extra"')]));
    expect(r.servers[0]?.targets).toEqual(["cursor"]);
  });
  it("rejects servers with both or neither of command and url, and bad names", () => {
    const r = parseSource(`servers:\n  both: { command: x, url: https://y }\n  none: { args: [] }\n  "bad name": { command: x }\n`);
    expect(r.servers).toEqual([]);
    expect(r.errors).toHaveLength(3);
  });
  it("warns about plain-text secrets in mcp.yaml itself", () => {
    const r = parseSource(`servers:\n  a: { command: x, env: { GITHUB_TOKEN: ghp_abcdefghijklmnopqrstuvwxyz0123456789 } }\n`);
    expect(r.warnings[0]).toMatch(/plain-text secret/);
  });
  it("warns when a secret is passed as an argument", () => {
    expect(parseSource(`servers:\n  a: { command: x, args: ["--key=\${secret:a/k}"] }\n`).warnings[0]).toMatch(/process list/);
  });
  it("reports YAML syntax errors", () => {
    expect(parseSource("servers: [").errors.length).toBeGreaterThan(0);
  });
});

describe("addServers", () => {
  it("keeps comments and existing servers", () => {
    const text = `# my notes\nversion: 1\nservers:\n  old: # keep\n    command: x\n`;
    const out = addServers(text, [{ name: "new", transport: "http", url: "https://n", targets: ["cursor"], enabled: true }]);
    expect(out).toContain("# my notes");
    expect(out).toContain("# keep");
    const r = parseSource(out);
    expect(r.servers.map((s) => s.name)).toEqual(["old", "new"]);
    expect(r.servers[1]?.targets).toEqual(["cursor"]);
  });
  it("starts a new file with the header", () => {
    const out = addServers("", [{ name: "a", transport: "stdio", command: "x", targets: ALL_TOOLS, enabled: true }]);
    expect(out).toMatch(/^# Lockkeeper source list/);
    expect(parseSource(out).servers[0]).toMatchObject({ name: "a", targets: ALL_TOOLS });
  });

  it("treats plain-text keys as errors in a shared (project) file", () => {
    const text = `version: 1\nservers:\n  gh:\n    command: npx\n    env: { GITHUB_TOKEN: ${GH} }\n  web:\n    url: https://x.example/mcp?api_key=abcdefghijklmnop\n  ok:\n    command: npx\n    env: { GITHUB_TOKEN: "\${secret:gh/token}" }\n`;
    expect(parseSource(text).errors).toEqual([]);
    const shared = parseSource(text, { shared: true });
    expect(shared.errors).toHaveLength(2);
    expect(shared.errors[0]).toMatch(/servers.gh: GITHUB_TOKEN looks like a plain-text secret/);
    expect(shared.errors[1]).toMatch(/servers.web: url\?api_key/);
  });
});
