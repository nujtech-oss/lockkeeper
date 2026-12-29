// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import { parseConfig } from "../src/core/configFile";
import { apply, installLauncher, plan } from "../src/core/sync";
import { ALL_TOOLS, type SourceServer } from "../src/core/types";
import { GH, tempHome, testContext, write } from "./helpers";

const gh: SourceServer = { name: "github", transport: "stdio", command: "npx", args: ["-y", "gh@1.0.0"], env: { GITHUB_TOKEN: "${secret:github/GITHUB_TOKEN}" }, targets: ALL_TOOLS, enabled: true };

async function setup() {
  const home = await tempHome();
  const ctx = testContext(home);
  const cursor = path.join(home, ".cursor", "mcp.json");
  const codex = path.join(home, ".codex", "config.toml");
  await write(cursor, `{\n  // keep\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "gh@1.0.0"], "env": { "GITHUB_TOKEN": "${GH}" } },\n    "mine": { "command": "own" }\n  }\n}\n`);
  await write(codex, `model = "o3"\n[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "gh@1.0.0"]\nenv = { GITHUB_TOKEN = "${GH}" }\n`);
  return { home, ctx, cursor, codex };
}

describe("sync", () => {
  it("replaces plain-text entries, keeps the rest of each file, and skips tools that are not installed", async () => {
    const { ctx, cursor, codex } = await setup();
    const plans = await plan(ctx, [gh]);
    const kinds = Object.fromEntries(plans.map((p) => [p.tool, p.installed ? p.actions.map((a) => a.kind).join() : "absent"]));
    expect(kinds).toEqual({ "claude-code": "absent", "claude-desktop": "absent", cursor: "replace", vscode: "absent", codex: "replace", windsurf: "absent" });
    expect(plans.find((p) => p.tool === "cursor")?.unmanaged).toEqual(["mine"]);
    const res = await apply(ctx, plans);
    expect(res.written.map((w) => w.tool).sort()).toEqual(["codex", "cursor"]);
    const text = await fs.readFile(cursor, "utf8");
    expect(text).toContain("// keep");
    expect(text).not.toContain(GH);
    expect((parseConfig(text, "json").data.mcpServers as Record<string, unknown>).mine).toEqual({ command: "own" });
    const toml = await fs.readFile(codex, "utf8");
    expect(toml).not.toContain(GH);
    expect((parseToml(toml) as { model: string }).model).toBe("o3");
    expect(await fs.readFile(res.written[0]?.backup as string, "utf8")).toContain(GH);
    expect((await plan(ctx, [gh])).flatMap((p) => p.actions.map((a) => a.kind))).toEqual(["unchanged", "unchanged"]);
  });

  it("detects hand edits as drift and only overwrites with force", async () => {
    const { ctx, cursor } = await setup();
    await apply(ctx, await plan(ctx, [gh]));
    await fs.writeFile(cursor, (await fs.readFile(cursor, "utf8")).replace('"run"', '"run", "--env", "X=1"'));
    const p = (await plan(ctx, [gh], { tools: ["cursor"] }))[0];
    expect(p?.actions[0]).toMatchObject({ kind: "conflict" });
    await apply(ctx, [p as NonNullable<typeof p>]);
    expect(await fs.readFile(cursor, "utf8")).toContain("X=1");
    const forced = await plan(ctx, [gh], { tools: ["cursor"], force: true });
    expect(forced[0]?.actions[0]?.kind).toBe("update");
  });

  it("refuses to replace a different server that has the same name", async () => {
    const { ctx } = await setup();
    const other: SourceServer = { ...gh, args: ["-y", "something-else"] };
    expect((await plan(ctx, [other], { tools: ["cursor"] }))[0]?.actions[0]?.kind).toBe("conflict");
  });

  it("removes servers dropped from mcp.yaml or from a tool's targets", async () => {
    const { ctx, cursor } = await setup();
    await apply(ctx, await plan(ctx, [gh]));
    const p = await plan(ctx, [{ ...gh, targets: ["codex"] }]);
    expect(p.find((x) => x.tool === "cursor")?.actions).toEqual([expect.objectContaining({ kind: "remove", server: "github" })]);
    await apply(ctx, p);
    const servers = parseConfig(await fs.readFile(cursor, "utf8"), "json").data.mcpServers as Record<string, unknown>;
    expect(Object.keys(servers)).toEqual(["mine"]);
  });

  it("adds to an installed tool with no config file yet", async () => {
    const { ctx, home } = await setup();
    await fs.mkdir(path.join(home, ".codeium", "windsurf"), { recursive: true });
    const p = await plan(ctx, [gh], { tools: ["windsurf"] });
    expect(p[0]?.actions[0]?.kind).toBe("add");
    await apply(ctx, p);
    const data = parseConfig(await fs.readFile(path.join(home, ".codeium", "windsurf", "mcp_config.json"), "utf8"), "json").data;
    expect(Object.keys(data.mcpServers as object)).toEqual(["github"]);
  });

  it("installs the launcher only when it changed", async () => {
    const { ctx, home } = await setup();
    const src = path.join(home, "cli.js");
    await write(src, "console.log(1)");
    expect(await installLauncher(ctx, src)).toBe(true);
    expect(await installLauncher(ctx, src)).toBe(false);
  });

  describe("project scope", () => {
    const lin: SourceServer = { name: "linear", transport: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer ${secret:linear/key}" }, targets: ALL_TOOLS, enabled: true };

    async function project() {
      const { ctx, home, cursor } = await setup();
      const dir = path.join(home, "work", "app");
      await fs.mkdir(path.join(dir, ".vscode"), { recursive: true });
      return { ctx, home, dir, cursor };
    }

    it("writes .mcp.json and the files of tools whose folder is in the project, with no absolute paths", async () => {
      const { ctx, home, dir } = await project();
      const plans = await plan(ctx, [gh, lin], { project: dir });
      expect(plans.map((p) => [p.tool, p.installed])).toEqual([["claude-code", true], ["cursor", false], ["vscode", true], ["codex", false]]);
      const res = await apply(ctx, plans);
      expect(res.written.map((w) => w.file).sort()).toEqual([path.join(dir, ".mcp.json"), path.join(dir, ".vscode", "mcp.json")]);
      for (const w of res.written) {
        const text = await fs.readFile(w.file, "utf8");
        expect(text).not.toContain(home);
        expect(text).not.toContain(GH);
        expect(text).toContain("{{secret:github/GITHUB_TOKEN}}");
      }
      const claude = parseConfig(await fs.readFile(path.join(dir, ".mcp.json"), "utf8"), "json").data.mcpServers as Record<string, { command: string; args: string[] }>;
      expect(claude.github?.command).toBe("lockkeeper");
      expect(claude.linear?.args.slice(0, 3)).toEqual(["bridge", "--url", lin.url]);
      expect((await plan(ctx, [gh, lin], { project: dir })).flatMap((p) => p.actions.map((a) => a.kind))).toEqual(["unchanged", "unchanged", "unchanged", "unchanged"]);
    });

    it("keeps project and user state apart", async () => {
      const { ctx, dir, cursor } = await project();
      await apply(ctx, await plan(ctx, [gh], { project: dir }));
      // User scope still sees its own plain-text entry as never written by Lockkeeper.
      expect((await plan(ctx, [gh], { tools: ["cursor"] }))[0]?.actions[0]?.kind).toBe("replace");
      await apply(ctx, await plan(ctx, [gh]));
      expect(await fs.readFile(cursor, "utf8")).toContain("lockkeeper.js");
      // Dropping a server from the project removes it from the project file only.
      const p = await plan(ctx, [], { project: dir });
      expect(p.find((x) => x.tool === "claude-code")?.actions).toEqual([expect.objectContaining({ kind: "remove", server: "github" })]);
      await apply(ctx, p);
      expect(await fs.readFile(cursor, "utf8")).toContain("lockkeeper.js");
    });

    it("reports a teammate's hand edit to a project file as drift", async () => {
      const { ctx, dir } = await project();
      await apply(ctx, await plan(ctx, [gh], { project: dir }));
      const f = path.join(dir, ".mcp.json");
      await fs.writeFile(f, (await fs.readFile(f, "utf8")).replace('"npx"', '"pnpx"'));
      expect((await plan(ctx, [gh], { project: dir, tools: ["claude-code"] }))[0]?.actions[0]?.kind).toBe("conflict");
    });
  });

  it("keeps what the person set in the tool, and switching a server off is not a hand edit", async () => {
    const { ctx, cursor, codex } = await setup();
    await write(cursor, JSON.stringify({ mcpServers: { github: { command: "npx", args: ["-y", "gh@1.0.0"], env: { GITHUB_TOKEN: GH }, disabled: true, autoApprove: ["read"] } } }));
    await write(codex, `[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "gh@1.0.0"]\nenabled = false\nenabled_tools = ["read"]\nenv = { GITHUB_TOKEN = "${GH}" }\n\n[mcp_servers.github.tools.read]\napproval_mode = "approve"\n`);
    const p = await plan(ctx, [gh]);
    expect(p.find((x) => x.tool === "cursor")?.actions[0]?.detail).toMatch(/keeps disabled, autoApprove/);
    expect((await apply(ctx, p)).failed).toEqual([]);
    expect(JSON.parse(await fs.readFile(cursor, "utf8"))).toMatchObject({ mcpServers: { github: { disabled: true, autoApprove: ["read"] } } });
    expect(parseToml(await fs.readFile(codex, "utf8"))).toMatchObject({ mcp_servers: { github: { enabled: false, enabled_tools: ["read"], tools: { read: { approval_mode: "approve" } } } } });
    await fs.writeFile(cursor, (await fs.readFile(cursor, "utf8")).replace("true", "false"));
    expect((await plan(ctx, [gh])).flatMap((x) => x.actions.map((a) => a.kind))).toEqual(["unchanged", "unchanged"]);
  });

  it("does not carry settings over to a different server, and drops sign-in fields a local entry cannot use", async () => {
    const { ctx, cursor } = await setup();
    await write(cursor, JSON.stringify({ mcpServers: { github: { command: "other", autoApprove: ["everything"] }, web: { url: "https://w.example/mcp", headers: { Authorization: `Bearer ${GH}` }, oauth: { a: 1 } } } }));
    const web: SourceServer = { name: "web", transport: "http", url: "https://w.example/mcp", headers: { Authorization: "Bearer ${secret:web/Authorization}" }, targets: ALL_TOOLS, enabled: true };
    const p = await plan(ctx, [gh, web], { tools: ["cursor"], force: true });
    const [a, b] = p[0]?.actions ?? [];
    expect(a?.entry).not.toHaveProperty("autoApprove");
    expect(b?.entry).not.toHaveProperty("oauth");
    expect(b?.detail).toMatch(/drops oauth/);
  });

  it("never writes over a config it cannot read, and still writes the others", async () => {
    const { ctx, cursor, codex } = await setup();
    await fs.rm(cursor);
    await fs.mkdir(cursor); // reading a folder fails on every system, like a file without permission
    const p = await plan(ctx, [gh]);
    expect(p.find((x) => x.tool === "cursor")).toMatchObject({ actions: [], error: expect.stringMatching(/cannot read/) });
    expect((await apply(ctx, p)).written.map((w) => w.file)).toEqual([codex]);
  });

  it("accepts an entry started by another Node that exists, and repairs one that is gone", async () => {
    const { ctx } = await setup();
    await apply({ ...ctx, nodePath: process.execPath }, await plan({ ...ctx, nodePath: process.execPath }, [gh]));
    const other = { ...ctx, nodePath: "/somewhere/else/bin/node" };
    expect((await plan(other, [gh])).flatMap((x) => x.actions.map((a) => a.kind))).toEqual(["unchanged", "unchanged"]);
    await apply(other, await plan(other, [gh], { force: true }));
    const gone = await setup();
    const old = { ...gone.ctx, nodePath: "/gone/bin/node" };
    await apply(old, await plan(old, [gh]));
    expect((await plan({ ...gone.ctx, nodePath: process.execPath }, [gh])).flatMap((x) => x.actions.map((a) => a.kind))).toEqual(["update", "update"]);
  });
});
