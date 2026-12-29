// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/core/exec";
import { ensureSessionBus, FileKeychain, IndexedKeychain, MacKeychain, openKeychain, SecretToolKeychain, WindowsCredentialManager } from "../src/core/keychain";
import { tempHome } from "./helpers";

function fake(reply: { code: number; stdout?: string; stderr?: string }) {
  const calls: Array<{ cmd: string; args: string[]; input?: string }> = [];
  const run: Exec = async (cmd, args, input) => {
    calls.push({ cmd, args, input });
    return { code: reply.code, stdout: reply.stdout ?? "", stderr: reply.stderr ?? "" };
  };
  return { run, calls };
}

/** Behaves like macOS `security`: hex for anything but printable ASCII, and at most 4 KB per line on stdin. */
function fakeMac() {
  const items = new Map<string, string>();
  const calls: Array<{ args: string[]; input?: string }> = [];
  const run: Exec = async (_cmd, args, input) => {
    calls.push({ args, input });
    const account = args[args.indexOf("-a") + 1] as string;
    if (args[0] === "-i") {
      const m = /-a "([^"]+)".* -X ([0-9a-f]*)\n$/.exec(input ?? "");
      if (!m || (input ?? "").length > 4096) return { code: 1, stdout: "", stderr: `security: unknown command "${input}"` };
      items.set(m[1] as string, Buffer.from(m[2] as string, "hex").toString("utf8"));
      return { code: 0, stdout: "", stderr: "" };
    }
    const v = items.get(account);
    if (v === undefined) return { code: 44, stdout: "", stderr: "not found" };
    if (args[0] === "delete-generic-password") items.delete(account);
    return { code: 0, stdout: `${/^[\x20-\x7e]*$/.test(v) ? v : Buffer.from(v).toString("hex")}\n`, stderr: "" };
  };
  return { run, calls, items };
}

describe("MacKeychain", () => {
  it("returns every kind of value as it was stored", async () => {
    const f = fakeMac();
    const k = new MacKeychain(f.run);
    for (const v of ["plain", "päss wörd", "line one\nline two\n", "x".repeat(2100), "é".repeat(3000), "lk-b64:1:abcd", " lead and trail "]) {
      await k.set("a/b", v);
      expect(await k.get("a/b")).toBe(v);
    }
    expect(f.items.size).toBe(1); // parts of the longer values are gone
    await k.set("a/b", "y".repeat(9000));
    expect(f.items.size).toBeGreaterThan(2);
    expect(await k.delete("a/b")).toBe(true);
    expect(f.items.size).toBe(0);
  });
  it("never repeats the key in an error", async () => {
    const secret = "s3cr3tvalue";
    const k = new MacKeychain(async (_c, _a, input) => ({ code: 1, stdout: "", stderr: `bad: ${input}` }));
    const e = (await k.set("a/b", secret).catch((x: unknown) => x)) as Error;
    expect(e.message).not.toContain(Buffer.from(secret).toString("hex"));
    expect(e.message).toMatch(/did not accept a\/b/);
  });
  it("writes through security -i with a hex password, never in argv", async () => {
    const f = fakeMac();
    await new MacKeychain(f.run).set("gh/TOKEN", "s3cr\"et");
    expect(f.calls[0]?.args).toEqual(["-i"]);
    expect(f.calls[0]?.input).toContain(`-X ${Buffer.from('s3cr"et').toString("hex")}`);
    expect(f.calls[0]?.input).not.toContain("s3cr");
  });
  it("reads with -w and maps exit 44 to missing", async () => {
    expect(await new MacKeychain(fake({ code: 0, stdout: "v\n" }).run).get("a")).toBe("v");
    expect(await new MacKeychain(fake({ code: 44 }).run).get("a")).toBeUndefined();
  });
  it("rejects names that could break the command line", async () => {
    await expect(new MacKeychain(fake({ code: 0 }).run).set('a" -w x', "v")).rejects.toThrow(/invalid secret name/);
  });
});

describe("SecretToolKeychain", () => {
  it("passes the secret on stdin", async () => {
    const f = fake({ code: 0 });
    await new SecretToolKeychain(f.run).set("a/b", "value");
    expect(f.calls[0]).toMatchObject({ cmd: "secret-tool", input: "value" });
    expect(f.calls[0]?.args).toEqual(["store", "--label=Lockkeeper: a/b", "service", "nujtech.lockkeeper", "account", "a/b"]);
  });
});

describe("WindowsCredentialManager", () => {
  it("sends script and base64 secret on stdin and decodes reads", async () => {
    const f = fake({ code: 0, stdout: `OK:${Buffer.from("päss").toString("base64")}\r\n` });
    const k = new WindowsCredentialManager(f.run);
    expect(await k.get("a/b")).toBe("päss");
    expect(f.calls[0]?.args).toEqual(["-NoProfile", "-NonInteractive", "-Command", "-"]);
    expect(f.calls[0]?.input).toContain("nujtech.lockkeeper:a/b");
    await k.set("a/b", "v");
    expect(f.calls[1]?.input).toContain(Buffer.from("v").toString("base64"));
    await expect(k.set("a/b", "x".repeat(2561))).rejects.toThrow(/at most 2,560 bytes/);
    const failing = new WindowsCredentialManager(async (_c, _a, input) => ({ code: 1, stdout: "", stderr: `at line: ${input}` }));
    const e = (await failing.set("a/b", "topsecret").catch((x: unknown) => x)) as Error;
    expect(e.message).not.toContain(Buffer.from("topsecret").toString("base64"));
  });
});

describe("FileKeychain and index", () => {
  it("stores, lists names only, and deletes", async () => {
    const home = await tempHome();
    const k = new IndexedKeychain(new FileKeychain(path.join(home, "s.json")), path.join(home, "refs.json"));
    await k.set("a/x", "1");
    await k.set("b", "2");
    expect(await k.get("a/x")).toBe("1");
    expect(await k.list()).toEqual(["a/x", "b"]);
    expect(await k.delete("a/x")).toBe(true);
    expect(await k.list()).toEqual(["b"]);
    expect(await k.get("a/x")).toBeUndefined();
  });
  it("picks a backend per platform", () => {
    expect(openKeychain("/h", "darwin", {}).kind).toBe("macOS Keychain");
    expect(openKeychain("/h", "win32", {}).kind).toBe("Windows Credential Manager");
    expect(openKeychain("/h", "linux", {}).kind).toBe("Secret Service (libsecret)");
    expect(openKeychain("/h", "darwin", { LOCKKEEPER_KEYCHAIN: "file" }).kind).toBe("file (not encrypted)");
  });

  it("finds the session bus for secret-tool when Codex cleared the environment", () => {
    const env: NodeJS.ProcessEnv = { HOME: "/home/me" };
    expect(ensureSessionBus(env, 1000, (p) => p === "/run/user/1000/bus")).toBe("unix:path=/run/user/1000/bus");
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1000/bus");
    const set: NodeJS.ProcessEnv = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/x" };
    expect(ensureSessionBus(set, 1000, () => true)).toBeUndefined();
    expect(ensureSessionBus({}, 1000, () => false)).toBeUndefined();
  });
});
