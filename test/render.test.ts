// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { decode, helperCommand, helperNeedsShell, quoteIfNeeded, render } from "../src/core/render";
import { ALL_TOOLS, type SourceServer } from "../src/core/types";
import { testContext } from "./helpers";

const ctx = testContext("/home/me");
const gh: SourceServer = {
  name: "github",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@modelcontextprotocol/server-github@2.0.0"],
  env: { GITHUB_PERSONAL_ACCESS_TOKEN: "${secret:github/pat}", LOG: "info" },
  targets: ALL_TOOLS,
  enabled: true,
};
const lin: SourceServer = { name: "linear", transport: "http", url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer ${secret:linear/key}", "X-Team": "eng" }, targets: ALL_TOOLS, enabled: true };

describe("render", () => {
  it("writes plain entries when there are no secrets", () => {
    const s: SourceServer = { ...gh, env: { LOG: "info" } };
    expect(render(s, "claude-code", ctx)).toMatchObject({ via: "plain", entry: { type: "stdio", command: "npx", env: { LOG: "info" } } });
    expect(render(s, "cursor", ctx).entry).not.toHaveProperty("type");
  });
  it("routes stdio secrets through the launcher, keeping plain env inline", () => {
    const r = render(gh, "cursor", ctx);
    expect(r.via).toBe("launcher");
    expect(r.entry).toEqual({
      command: "/usr/local/bin/node",
      args: [ctx.launcherPath, "run", "--env", "GITHUB_PERSONAL_ACCESS_TOKEN={{secret:github/pat}}", "--", "npx", "-y", "@modelcontextprotocol/server-github@2.0.0"],
      env: { LOG: "info" },
    });
    expect(JSON.stringify(r.entry)).not.toContain("${");
  });
  it("uses headersHelper in Claude Code and http_headers_helper in Codex", () => {
    const c = render(lin, "claude-code", ctx);
    expect(c.via).toBe("headers-helper");
    expect(c.entry).toEqual({ type: "http", url: lin.url, headers: { "X-Team": "eng" }, headersHelper: `/usr/local/bin/node ${ctx.launcherPath} headers linear` });
    expect(render(lin, "codex", ctx).entry).toEqual({ url: lin.url, http_headers: { "X-Team": "eng" }, http_headers_helper: `/usr/local/bin/node ${ctx.launcherPath} headers linear` });
  });
  it("bridges remote secrets for tools without a helper, and every remote server for Claude Desktop", () => {
    for (const tool of ["cursor", "vscode", "windsurf", "claude-desktop"] as const) {
      const r = render(lin, tool, ctx);
      expect(r.via).toBe("bridge");
      expect((r.entry?.args as string[]).slice(1)).toEqual(["bridge", "--url", lin.url, "--header", "Authorization=Bearer {{secret:linear/key}}", "--header", "X-Team=eng"]);
    }
    const open: SourceServer = { ...lin, headers: undefined };
    expect(render(open, "windsurf", ctx).entry).toEqual({ serverUrl: lin.url });
    expect(render(open, "vscode", ctx).entry).toEqual({ type: "http", url: lin.url });
    expect(render(open, "claude-desktop", ctx).via).toBe("bridge");
  });
  it("reports legacy SSE servers it cannot secure", () => {
    const r = render({ ...lin, transport: "sse" }, "cursor", ctx);
    expect(r.entry).toBeUndefined();
    expect(r.unsupported[0]).toMatch(/legacy SSE/);
  });
});

describe("decode", () => {
  it("round-trips launcher and bridge entries back to the source spec", () => {
    for (const tool of ALL_TOOLS) {
      const d = decode(tool, render(gh, tool, ctx).entry);
      expect(d.managed).toBe(true);
      expect(d.spec).toEqual({ transport: "stdio", command: "npx", args: gh.args, env: gh.env });
    }
    const b = decode("cursor", render(lin, "cursor", ctx).entry);
    expect(b).toMatchObject({ managed: true, spec: { transport: "http", url: lin.url, headers: lin.headers } });
  });
  it("reads native entries and notes what it cannot represent", () => {
    expect(decode("windsurf", { serverUrl: "https://x", headers: { A: "1" } }).spec).toEqual({ transport: "http", url: "https://x", headers: { A: "1" } });
    expect(decode("codex", { url: "https://x", bearer_token_env_var: "TOK" }).notes).toEqual(["bearer token from $TOK"]);
    expect(decode("vscode", { type: "stdio", command: "x", envFile: ".env" }).notes[0]).toMatch(/env from .env/);
    expect(decode("claude-code", { type: "http", url: "https://x", headersHelper: `"/n" "/h/.nujtech/lockkeeper/lockkeeper.js" headers x` }).managed).toBe(true);
  });
});

describe("helper command quoting (Codex runs it as a plain command string)", () => {
  it("leaves simple paths bare, so it works with or without a shell", () => {
    expect(quoteIfNeeded("/opt/homebrew/bin/node")).toBe("/opt/homebrew/bin/node");
    expect(quoteIfNeeded("C:\\Users\\me\\node.exe")).toBe("C:\\Users\\me\\node.exe");
    expect(helperNeedsShell(ctx)).toBe(false);
  });
  it("quotes paths with spaces or shell characters and flags them for doctor", () => {
    const spaced = { ...ctx, nodePath: "/Applications/My Node/bin/node", launcherPath: "/Users/a b/.nujtech/lockkeeper/lockkeeper.js" };
    expect(helperCommand(spaced, "linear")).toBe(`"/Applications/My Node/bin/node" "/Users/a b/.nujtech/lockkeeper/lockkeeper.js" headers linear`);
    expect(quoteIfNeeded('/x/$HOME"`')).toBe('"/x/\\$HOME\\"\\`"');
    expect(helperNeedsShell(spaced)).toBe(true);
    expect(decode("codex", { url: "https://x", http_headers_helper: helperCommand(spaced, "linear") }).managed).toBe(true);
  });
});

describe("portable (project-scope) entries", () => {
  const pctx = { ...ctx, portable: true };
  it("launch through lockkeeper on PATH, with no absolute paths", () => {
    const r = render(gh, "claude-code", pctx);
    expect(r.entry).toEqual({ type: "stdio", command: "lockkeeper", args: ["run", "--env", "GITHUB_PERSONAL_ACCESS_TOKEN={{secret:github/pat}}", "--", "npx", "-y", "@modelcontextprotocol/server-github@2.0.0"], env: { LOG: "info" } });
    expect(JSON.stringify(r.entry)).not.toContain(ctx.home);
  });
  it("bridge remote secrets even where the tool has a headers helper", () => {
    for (const tool of ["claude-code", "codex", "cursor", "vscode"] as const) {
      const r = render(lin, tool, pctx);
      expect(r.via).toBe("bridge");
      expect(r.entry).toMatchObject({ command: "lockkeeper", args: ["bridge", "--url", lin.url, "--header", "Authorization=Bearer {{secret:linear/key}}", "--header", "X-Team=eng"] });
      expect(JSON.stringify(r.entry)).not.toContain(ctx.home);
    }
  });
  it("decode back to the source spec", () => {
    expect(decode("vscode", render(gh, "vscode", pctx).entry)).toMatchObject({ managed: true, spec: { transport: "stdio", command: "npx", env: gh.env } });
    expect(decode("codex", render(lin, "codex", pctx).entry)).toMatchObject({ managed: true, spec: { transport: "http", url: lin.url, headers: lin.headers } });
    expect(decode("cursor", { command: "lockkeeper", args: ["status"] }).managed).toBe(false);
  });
});

describe("helper with a custom source list", () => {
  it("puts the path on the command line, because Codex clears the environment", () => {
    const c = { ...ctx, env: { ...ctx.env, LOCKKEEPER_SOURCE: "/srv/team mcp.yaml" } };
    expect(helperCommand(c, "linear")).toBe(`/usr/local/bin/node ${ctx.launcherPath} headers linear --source "/srv/team mcp.yaml"`);
  });
});
