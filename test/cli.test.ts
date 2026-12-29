// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { GH, tempHome, write } from "./helpers";

let cli = "";
beforeAll(async () => {
  const dir = await tempHome();
  cli = path.join(dir, "cli.js");
  await build({ entryPoints: [path.join(__dirname, "..", "src", "cli.ts")], bundle: true, platform: "node", format: "cjs", mainFields: ["module", "main"], outfile: cli, logLevel: "silent" });
}, 30_000);

describe("lockkeeper CLI, end to end on real files", () => {
  it("scan, import, sync, then launch a server with its key from the keychain", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file", XDG_CONFIG_HOME: path.join(home, ".config"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
    const lk = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
    const cursor = path.join(home, ".cursor", "mcp.json");
    await write(cursor, JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: ["-e", "process.stdout.write(process.env.GITHUB_TOKEN)"], env: { GITHUB_TOKEN: GH } } } }, null, 2));

    expect(lk("scan")).toContain("1 plain-text key(s) found");
    expect(lk("import")).toContain("keychain echo/GITHUB_TOKEN");
    expect(await fs.readFile(path.join(home, ".nujtech", "mcp.yaml"), "utf8")).not.toContain(GH);
    expect(lk("sync")).toMatch(/replace\s+echo/);
    const text = await fs.readFile(cursor, "utf8");
    expect(text).not.toContain(GH);
    expect(lk("scan")).toContain("No plain-text keys found.");
    expect(lk("status")).toContain("Everything is in sync.");

    // Start the server exactly as Cursor would, from the written entry.
    const entry = (JSON.parse(text) as { mcpServers: { echo: { command: string; args: string[] } } }).mcpServers.echo;
    expect(execFileSync(entry.command, entry.args, { env, encoding: "utf8" })).toBe(GH);
    expect(lk("secrets")).toContain("ok      echo/GITHUB_TOKEN");
  }, 30_000);

  it("sync refreshes an old launcher even when no config changes, and the launcher finds node on a GUI's short PATH", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file", XDG_CONFIG_HOME: path.join(home, ".config"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
    const lk = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
    execFileSync(process.execPath, [cli, "set", "t/key"], { env, input: "v-1" });
    await write(path.join(home, ".cursor", "mcp.json"), "{}");
    await write(path.join(home, ".nujtech", "mcp.yaml"), `version: 1\nservers:\n  echo:\n    command: node\n    args: ["-e", "process.stdout.write(process.env.T)"]\n    env: { T: "\${secret:t/key}" }\n`);
    lk("sync");
    const launcher = path.join(home, ".nujtech", "lockkeeper", "lockkeeper.js");
    await fs.writeFile(launcher, "// an older lockkeeper\n");
    const out = lk("sync");
    expect(out).toContain("Everything is in sync.");
    expect(out).toContain("Installed launcher");
    expect(await fs.readFile(launcher, "utf8")).toBe(await fs.readFile(cli, "utf8"));

    // Claude Desktop and Cursor started from the Dock give servers PATH=/usr/bin:/bin; `node` must still start.
    const entry = (JSON.parse(await fs.readFile(path.join(home, ".cursor", "mcp.json"), "utf8")) as { mcpServers: { echo: { command: string; args: string[] } } }).mcpServers.echo;
    const gui = { LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file", HOME: home, PATH: "/usr/bin:/bin" };
    expect(execFileSync(entry.command, entry.args, { env: gui, encoding: "utf8" })).toBe("v-1");
  }, 30_000);

  it("stores a piped secret and exits 78 when a server's secret is missing", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file" };
    execFileSync(process.execPath, [cli, "set", "a/b"], { env, input: "value\n" });
    const out = execFileSync(process.execPath, [cli, "run", "--env", "V={{secret:a/b}}", "--", process.execPath, "-e", "process.stdout.write(process.env.V)"], { env, encoding: "utf8" });
    expect(out).toBe("value");
    let code = 0;
    try {
      execFileSync(process.execPath, [cli, "run", "--env", "V={{secret:none}}", "--", process.execPath, "-e", "1"], { env, stdio: "pipe" });
    } catch (e) {
      code = (e as { status: number }).status;
    }
    expect(code).toBe(78);
  }, 30_000);

  it("syncs a project's shared files with secret names only, and status --check fails on drift", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file", XDG_CONFIG_HOME: path.join(home, ".config"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
    const lk = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
    const code = (...args: string[]) => {
      try {
        execFileSync(process.execPath, [cli, ...args], { env, stdio: "pipe" });
        return 0;
      } catch (e) {
        return (e as { status: number }).status;
      }
    };
    const dir = path.join(home, "app");
    await write(path.join(dir, ".nujtech", "mcp.yaml"), `version: 1\nservers:\n  gh:\n    command: npx\n    args: [-y, gh@1.0.0]\n    env: { GITHUB_TOKEN: "\${secret:gh/token}" }\n`);
    expect(code("status", "--project", dir, "--check")).toBe(1);
    const out = lk("sync", "--project", dir);
    expect(out).toContain(`wrote ${path.join(dir, ".mcp.json")}`);
    expect(out).toContain("lockkeeper set gh/token");
    const written = await fs.readFile(path.join(dir, ".mcp.json"), "utf8");
    expect(written).not.toContain(home);
    expect(JSON.parse(written).mcpServers.gh.command).toBe("lockkeeper");
    expect(code("status", "--project", dir, "--check")).toBe(0);

    // A key pasted into the shared file is refused before anything is written.
    await write(path.join(dir, ".nujtech", "mcp.yaml"), `version: 1\nservers:\n  gh:\n    command: npx\n    env: { GITHUB_TOKEN: ${GH} }\n`);
    expect(code("sync", "--project", dir)).toBe(1);
    expect(await fs.readFile(path.join(dir, ".mcp.json"), "utf8")).toBe(written);
  }, 30_000);

  it("rotates only existing secrets, prints its version, and doctor passes on a clean setup", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file" };
    const run = (input: string | undefined, ...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, input, encoding: "utf8", stdio: "pipe" });
    expect(() => run("v2\n", "rotate", "x/y")).toThrow();
    run("v1\n", "set", "x/y");
    expect(run("v2\n", "rotate", "x/y")).toContain("Replaced x/y");
    expect(run(undefined, "run", "--env", "V={{secret:x/y}}", "--", process.execPath, "-e", "process.stdout.write(process.env.V)")).toBe("v2");
    expect(run(undefined, "--version").trim()).toMatch(/^(dev|\d+\.\d+\.\d+)$/);
    const doc = run(undefined, "doctor");
    expect(doc).toContain("write, read and delete: ok");
    expect(doc).toContain("No problems found.");
  }, 30_000);

  it.skipIf(process.platform === "win32")("writes a Codex headers helper that works when run with sh -c, as Codex does", async () => {
    const home = await tempHome();
    const env = { ...process.env, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file", CODEX_HOME: "" };
    const lk = (input: string | undefined, ...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, input, encoding: "utf8" });
    await write(path.join(home, ".codex", "config.toml"), 'model = "o3"\n');
    await write(path.join(home, ".nujtech", "mcp.yaml"), `version: 1\nservers:\n  linear:\n    url: https://mcp.linear.app/mcp\n    headers: { Authorization: "Bearer \${secret:linear/key}" }\n    targets: [codex]\n`);
    lk("lin_api_secretvalue\n", "set", "linear/key");
    lk(undefined, "sync");
    const toml = await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8");
    expect(toml).not.toContain("lin_api_secretvalue");
    const helper = /http_headers_helper = "(.*)"/.exec(toml)?.[1]?.replace(/\\"/g, '"') as string;
    const minimal = { HOME: home, PATH: process.env.PATH, LOCKKEEPER_TEST_HOME: home, LOCKKEEPER_KEYCHAIN: "file" };
    expect(JSON.parse(execFileSync("sh", ["-c", helper], { env: minimal, encoding: "utf8" }))).toEqual({ Authorization: "Bearer lin_api_secretvalue" });
  }, 30_000);
});
