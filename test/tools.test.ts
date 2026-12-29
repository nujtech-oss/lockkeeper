// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLS } from "../src/core/tools";

describe("config locations", () => {
  const home = "/h";
  it("macOS", () => {
    expect(TOOLS["claude-desktop"].userFile(home, "darwin", {})).toBe(path.join(home, "Library/Application Support/Claude/claude_desktop_config.json"));
    expect(TOOLS.vscode.userFile(home, "darwin", {})).toBe(path.join(home, "Library/Application Support/Code/User/mcp.json"));
  });
  it("Windows uses APPDATA", () => {
    expect(TOOLS["claude-desktop"].userFile(home, "win32", { APPDATA: "/appdata" })).toBe(path.join("/appdata", "Claude", "claude_desktop_config.json"));
    expect(TOOLS.vscode.userFile(home, "win32", { APPDATA: "/appdata" })).toBe(path.join("/appdata", "Code", "User", "mcp.json"));
  });
  it("Linux uses XDG_CONFIG_HOME or ~/.config", () => {
    expect(TOOLS.vscode.userFile(home, "linux", {})).toBe(path.join(home, ".config/Code/User/mcp.json"));
    expect(TOOLS.vscode.userFile(home, "linux", { XDG_CONFIG_HOME: "/x" })).toBe(path.join("/x/Code/User/mcp.json"));
  });
  it("home-relative tools and overrides", () => {
    expect(TOOLS["claude-code"].userFile(home, "linux", {})).toBe(path.join(home, ".claude.json"));
    expect(TOOLS["claude-code"].userFile(home, "linux", { CLAUDE_CONFIG_DIR: "/c" })).toBe(path.join("/c", ".claude.json"));
    expect(TOOLS.codex.userFile(home, "linux", { CODEX_HOME: "/cx" })).toBe(path.join("/cx", "config.toml"));
    expect(TOOLS.cursor.userFile(home, "linux", {})).toBe(path.join(home, ".cursor/mcp.json"));
    expect(TOOLS.windsurf.userFile(home, "linux", {})).toBe(path.join(home, ".codeium/windsurf/mcp_config.json"));
  });
});
