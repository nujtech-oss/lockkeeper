// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { scan } from "../src/core/scan";
import { GH, LIN, tempHome, write } from "./helpers";

describe("scan", () => {
  it("reads user, local and project scopes and finds plain-text keys", async () => {
    const home = await tempHome();
    const ws = path.join(home, "proj");
    await write(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { gh: { command: "npx", env: { GITHUB_TOKEN: GH } } }, projects: { [ws]: { mcpServers: { loc: { command: "x" } } } } }));
    await write(path.join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { lin: { type: "http", url: "https://l", headers: { Authorization: `Bearer ${LIN}` } } } }));
    await write(path.join(home, ".codex", "config.toml"), `[mcp_servers.cx]\ncommand = "y"\nenv = { API_KEY = "abcdefgh12345678" }\n`);
    await write(path.join(home, ".cursor", "mcp.json"), "{ not json");
    const r = await scan({ home, platform: "linux", env: {}, workspaces: [ws] });
    expect(r.servers.map((s) => `${s.tool}:${s.scope}:${s.name}`).sort()).toEqual(["claude-code:local:loc", "claude-code:project:lin", "claude-code:user:gh", "codex:user:cx"]);
    expect(r.findings.map((f) => `${f.server}:${f.location}`).sort()).toEqual(["cx:env.API_KEY", "gh:env.GITHUB_TOKEN", "lin:headers.Authorization"]);
    expect(r.findings.every((f) => !f.masked.includes(GH))).toBe(true);
    expect(r.files.find((f) => f.tool === "cursor")?.error).toBeTruthy();
  });
});
