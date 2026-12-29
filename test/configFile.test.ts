// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { tempHome, write } from "./helpers";
import { parse as parseToml } from "smol-toml";
import { atomicWrite, editConfig, editJson, editToml, getPath, parseConfig, readText } from "../src/core/configFile";

describe("editJson", () => {
  it("keeps comments and other keys while setting and removing entries", () => {
    const text = `{\n  // mine\n  "other": 1,\n  "mcpServers": {\n    "a": { "command": "x" },\n    "b": { "command": "y" }\n  }\n}\n`;
    const out = editJson(text, ["mcpServers"], [
      { name: "a", value: { command: "z" } },
      { name: "b", value: undefined },
      { name: "c", value: { url: "https://c" } },
    ]);
    expect(out).toContain("// mine");
    const data = parseConfig(out, "json").data;
    expect(data.other).toBe(1);
    expect(getPath(data, ["mcpServers"])).toEqual({ a: { command: "z" }, c: { url: "https://c" } });
  });
  it("creates the file and the server map", () => {
    expect(parseConfig(editJson("", ["servers"], [{ name: "a", value: { type: "stdio", command: "x" } }]), "json").data).toEqual({ servers: { a: { type: "stdio", command: "x" } } });
  });
});

describe("editToml", () => {
  const text = `model = "gpt-5"\n# keep this comment\n\n[mcp_servers.a]\ncommand = "x"\n\n[mcp_servers.a.env]\nK = "v"\n\n[mcp_servers.other]\ncommand = "keep"\n\n[profiles.p]\nmodel = "o3"\n`;
  it("replaces a server and its sub-tables, keeping everything else", () => {
    const out = editToml(text, ["mcp_servers"], [{ name: "a", value: { command: "new", args: ["1"] } }]);
    expect(out).toContain("# keep this comment");
    const d = parseToml(out) as Record<string, Record<string, unknown>>;
    expect(d.mcp_servers).toEqual({ a: { command: "new", args: ["1"] }, other: { command: "keep" } });
    expect(d.profiles).toEqual({ p: { model: "o3" } });
    expect(d.model).toBe("gpt-5");
  });
  it("removes a server and quotes odd names", () => {
    const out = editToml(text, ["mcp_servers"], [
      { name: "a", value: undefined },
      { name: "my.srv", value: { url: "https://x" } },
    ]);
    const d = parseToml(out) as Record<string, Record<string, unknown>>;
    expect(Object.keys(d.mcp_servers ?? {})).toEqual(["other", "my.srv"]);
    const again = editToml(out, ["mcp_servers"], [{ name: "my.srv", value: undefined }]);
    expect(Object.keys((parseToml(again) as Record<string, Record<string, unknown>>).mcp_servers ?? {})).toEqual(["other"]);
  });
});

describe("editConfig", () => {
  it("keeps a comment that belongs to the table after a replaced one, and Windows line ends", () => {
    const t = '[mcp_servers.a]\ncommand = "x"\n# inside a\nargs = []\n\n# my own note about tui\n[tui]\ntheme = "dark"\n'.replace(/\n/g, "\r\n");
    const out = editConfig(t, "toml", ["mcp_servers"], [{ name: "a", value: { command: "y" } }]);
    expect(out).toContain("# my own note about tui\r\n[tui]");
    expect(out).not.toMatch(/[^\r]\n/);
    const json = editConfig('{\r\n  "mcpServers": {}\r\n}\r\n', "json", ["mcpServers"], [{ name: "a", value: { command: "y" } }]);
    expect(json).not.toMatch(/[^\r]\n/);
  });
  it("replaces a server whose table name is quoted, and leaves dates alone", () => {
    const t = 'day = 2026-01-02\nat = 2026-01-02T03:04:05\n["mcp_servers"."a"]\ncommand = "x"\n';
    const d = parseToml(editConfig(t, "toml", ["mcp_servers"], [{ name: "a", value: { command: "y" } }])) as Record<string, Record<string, unknown>>;
    expect(d.mcp_servers).toEqual({ a: { command: "y" } });
  });
  it("refuses to write a file it cannot edit without losing something", () => {
    const inline = 'mcp_servers = { a = { command = "x" }, b = { command = "keep" } }\n';
    expect(() => editConfig(inline, "toml", ["mcp_servers"], [{ name: "a", value: { command: "y" } }])).toThrow(/left as it is|safely/);
    expect(() => editConfig("{ nope", "json", ["mcpServers"], [])).toThrow();
  });
  it("accepts removing the last server", () => {
    expect(parseToml(editConfig('x = 1\n[mcp_servers.a]\ncommand = "x"\n', "toml", ["mcp_servers"], [{ name: "a", value: undefined }]))).toEqual({ x: 1 });
    expect(parseConfig(editConfig('{"mcpServers":{"a":{}}}', "json", ["mcpServers"], [{ name: "a", value: undefined }]), "json").data).toEqual({ mcpServers: {} });
  });
});

describe("files", () => {
  it("tells a missing file from one that cannot be read", async () => {
    const dir = await tempHome();
    expect(await readText(path.join(dir, "none"))).toBeUndefined();
    await expect(readText(dir)).rejects.toThrow(/cannot read/);
  });
  it.skipIf(process.platform === "win32")("writes through a link and keeps it", async () => {
    const dir = await tempHome();
    const real = path.join(dir, "dotfiles", "mcp.json");
    const link = path.join(dir, "mcp.json");
    await write(real, "old");
    await fs.symlink(real, link);
    await atomicWrite(link, "new");
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(real, "utf8")).toBe("new");
  });
});

describe("parseConfig", () => {
  it("reports broken files instead of throwing", () => {
    expect(parseConfig("{ nope", "json").error).toBeTruthy();
    expect(parseConfig("a = = 1", "toml").error).toBeTruthy();
    expect(parseConfig("", "json")).toEqual({ data: {} });
  });
});
