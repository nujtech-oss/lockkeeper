// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import { exec as realExec, type Exec } from "./exec";
import { REF_PATTERN } from "./secrets";

/**
 * Where secrets live. Each OS backend shells out to the platform's own tool with an argument
 * array, and passes the secret on stdin, never on the command line.
 *
 * Vendor facts, checked 2026-12-07:
 * - macOS: `/usr/bin/security`. Writes go through `security -i` (commands on stdin) with the
 *   password hex-encoded (`-X`), so it never appears in the process list. Exit 44 = not found.
 * - Linux: `secret-tool` from libsecret. `store` reads the secret from stdin.
 * - Windows: Credential Manager through PowerShell P/Invoke of CredReadW / CredWriteW / CredDeleteW,
 *   script and secret sent on stdin. Generic credentials, target `nujtech.lockkeeper:<ref>`.
 */
export interface Keychain {
  readonly kind: string;
  get(ref: string): Promise<string | undefined>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<boolean>;
}

export const SERVICE = "nujtech.lockkeeper";

function checkRef(ref: string): void {
  if (!REF_PATTERN.test(ref)) throw new Error(`invalid secret name "${ref}": use letters, digits, . _ - and /`);
}

/** Characters per item, well under the 4 KB line `security -i` reads once hex has doubled them. */
const MAC_PART = 1800;
const MAC_PACKED = /^lk-b64:(\d+):([A-Za-z0-9+/=]*)$/;

export class MacKeychain implements Keychain {
  readonly kind = "macOS Keychain";
  constructor(private readonly run: Exec = realExec) {}
  private async read(account: string): Promise<string | undefined> {
    const r = await this.run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
    if (r.code === 44) return undefined;
    if (r.code !== 0) throw new Error(`security: ${r.stderr.trim()}`);
    return r.stdout.replace(/\n$/, "");
  }
  async get(ref: string): Promise<string | undefined> {
    checkRef(ref);
    const first = await this.read(ref);
    const packed = first === undefined ? null : MAC_PACKED.exec(first);
    if (!packed) return first;
    let b64 = packed[2] as string;
    for (let i = 2; i <= Number(packed[1]); i++) {
      const part = await this.read(`${ref}#${i}`);
      if (part === undefined) throw new Error(`the keychain holds only part of ${ref}; store it again with: lockkeeper set ${ref}`);
      b64 += part;
    }
    return Buffer.from(b64, "base64").toString("utf8");
  }
  private async write(account: string, text: string): Promise<void> {
    const line = `add-generic-password -U -s "${SERVICE}" -a "${account}" -l "Lockkeeper: ${account}" -X ${Buffer.from(text, "utf8").toString("hex")}\n`;
    const r = await this.run("/usr/bin/security", ["-i"], line);
    // Its error output can repeat what it was given, key included, so only the exit code is passed on.
    if (r.code !== 0 || r.stderr.trim()) throw new Error(`macOS Keychain did not accept ${account} (security, exit ${r.code})`);
  }
  async set(ref: string, value: string): Promise<void> {
    checkRef(ref);
    // `security` prints anything but printable ASCII as hex, and reads lines of at most 4 KB. Such
    // values are stored as base64, in as many items as they need.
    const plain = /^[\x20-\x7e]*$/.test(value) && value.length <= MAC_PART && !MAC_PACKED.test(value);
    const b64 = Buffer.from(value, "utf8").toString("base64");
    const parts = plain ? [value] : (b64.match(new RegExp(`.{1,${MAC_PART}}`, "g")) ?? [""]);
    for (let i = parts.length; i >= 1; i--) {
      const text = parts[i - 1] as string;
      await this.write(i === 1 ? ref : `${ref}#${i}`, i === 1 && !plain ? `lk-b64:${parts.length}:${text}` : text);
    }
    await this.dropParts(ref, parts.length + 1);
    if ((await this.get(ref)) !== value) throw new Error(`macOS Keychain did not return what was stored for ${ref}`);
  }
  private async drop(account: string): Promise<boolean> {
    return (await this.run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", account])).code === 0;
  }
  /** Items left over from a longer value. */
  private async dropParts(ref: string, from: number): Promise<void> {
    for (let i = from; i < from + 100 && (await this.drop(`${ref}#${i}`)); i++);
  }
  async delete(ref: string): Promise<boolean> {
    checkRef(ref);
    const ok = await this.drop(ref);
    await this.dropParts(ref, 2);
    return ok;
  }
}

export class SecretToolKeychain implements Keychain {
  readonly kind = "Secret Service (libsecret)";
  constructor(private readonly run: Exec = realExec) {}
  async get(ref: string): Promise<string | undefined> {
    checkRef(ref);
    const r = await this.run("secret-tool", ["lookup", "service", SERVICE, "account", ref]);
    if (r.code !== 0) return undefined;
    return r.stdout;
  }
  async set(ref: string, value: string): Promise<void> {
    checkRef(ref);
    const r = await this.run("secret-tool", ["store", `--label=Lockkeeper: ${ref}`, "service", SERVICE, "account", ref], value);
    if (r.code !== 0) throw new Error(`secret-tool: ${r.stderr.trim() || `exit ${r.code}`}`);
  }
  async delete(ref: string): Promise<boolean> {
    checkRef(ref);
    const r = await this.run("secret-tool", ["clear", "service", SERVICE, "account", ref]);
    return r.code === 0;
  }
}

const WIN_PRELUDE = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class LkCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredReadW(string t, int type, int f, out IntPtr c);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredWriteW(ref CREDENTIAL c, int f);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredDeleteW(string t, int type, int f);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static string Read(string t) { IntPtr p; if (!CredReadW(t, 1, 0, out p)) return null;
    try { var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); var b = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return Convert.ToBase64String(b); } finally { CredFree(p); } }
  public static void Write(string t, string b64) { var b = Convert.FromBase64String(b64); var c = new CREDENTIAL();
    c.Type = 1; c.TargetName = t; c.Persist = 2; c.UserName = "lockkeeper"; c.CredentialBlobSize = b.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
    try { if (!CredWriteW(ref c, 0)) throw new Exception("CredWrite failed: " + Marshal.GetLastWin32Error()); } finally { Marshal.FreeHGlobal(c.CredentialBlob); } }
  public static bool Delete(string t) { return CredDeleteW(t, 1, 0); }
}
"@
`;

export class WindowsCredentialManager implements Keychain {
  readonly kind = "Windows Credential Manager";
  constructor(private readonly run: Exec = realExec) {}
  private async ps(body: string): Promise<string> {
    const r = await this.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], `${WIN_PRELUDE}\n${body}\n`);
    // PowerShell quotes the failing line, key included, so only the known part of its message is passed on.
    if (r.code !== 0) throw new Error(`Credential Manager: ${/CredWrite failed: \d+/.exec(r.stderr)?.[0] ?? `exit ${r.code}`}`);
    return r.stdout.trim();
  }
  private target(ref: string): string {
    checkRef(ref);
    return `${SERVICE}:${ref}`;
  }
  async get(ref: string): Promise<string | undefined> {
    const out = await this.ps(`$r = [LkCred]::Read('${this.target(ref)}'); if ($r -eq $null) { 'MISSING' } else { 'OK:' + $r }`);
    return out.startsWith("OK:") ? Buffer.from(out.slice(3), "base64").toString("utf8") : undefined;
  }
  async set(ref: string, value: string): Promise<void> {
    if (Buffer.byteLength(value, "utf8") > 2560) throw new Error("Windows Credential Manager stores at most 2,560 bytes per key, and this one is longer");
    await this.ps(`[LkCred]::Write('${this.target(ref)}', '${Buffer.from(value, "utf8").toString("base64")}')`);
  }
  async delete(ref: string): Promise<boolean> {
    return (await this.ps(`[LkCred]::Delete('${this.target(ref)}')`)) === "True";
  }
}

/**
 * Plain JSON file, mode 0600. Only for tests and headless CI where no keychain exists.
 * Selected with LOCKKEEPER_KEYCHAIN=file; `lockkeeper doctor` warns when it is in use.
 */
export class FileKeychain implements Keychain {
  readonly kind = "file (not encrypted)";
  constructor(private readonly file: string) {}
  private async load(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await fs.readFile(this.file, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }
  private async save(data: Record<string, string>): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    await fs.writeFile(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }
  async get(ref: string): Promise<string | undefined> {
    checkRef(ref);
    return (await this.load())[ref];
  }
  async set(ref: string, value: string): Promise<void> {
    checkRef(ref);
    const d = await this.load();
    d[ref] = value;
    await this.save(d);
  }
  async delete(ref: string): Promise<boolean> {
    const d = await this.load();
    if (!(ref in d)) return false;
    delete d[ref];
    await this.save(d);
    return true;
  }
}

/**
 * Wraps a backend and keeps a list of the secret names (never values) Lockkeeper has stored,
 * because OS keychains cannot list items by service cheaply.
 */
export class IndexedKeychain implements Keychain {
  constructor(
    private readonly inner: Keychain,
    private readonly indexFile: string,
  ) {}
  get kind(): string {
    return this.inner.kind;
  }
  async list(): Promise<string[]> {
    try {
      return (JSON.parse(await fs.readFile(this.indexFile, "utf8")) as string[]).sort();
    } catch {
      return [];
    }
  }
  private async writeIndex(refs: string[]): Promise<void> {
    await fs.mkdir(path.dirname(this.indexFile), { recursive: true, mode: 0o700 });
    await fs.writeFile(this.indexFile, JSON.stringify([...new Set(refs)].sort(), null, 2));
  }
  get(ref: string): Promise<string | undefined> {
    return this.inner.get(ref);
  }
  async set(ref: string, value: string): Promise<void> {
    await this.inner.set(ref, value);
    await this.writeIndex([...(await this.list()), ref]);
  }
  async delete(ref: string): Promise<boolean> {
    const ok = await this.inner.delete(ref);
    await this.writeIndex((await this.list()).filter((r) => r !== ref));
    return ok;
  }
}

export function stateDir(home: string, env: NodeJS.ProcessEnv): string {
  return env.LOCKKEEPER_HOME || path.join(home, ".nujtech", "lockkeeper");
}

/**
 * Codex starts MCP servers and header helpers with a cleared environment (HOME, PATH, USER and a few
 * more), so `secret-tool` cannot find the session bus. The bus of a systemd user session is at a fixed
 * path; point libsecret at it when the variable is missing. Returns the address it set, if any.
 */
export function ensureSessionBus(env: NodeJS.ProcessEnv, uid: number | undefined, exists: (p: string) => boolean = existsSync): string | undefined {
  if (env.DBUS_SESSION_BUS_ADDRESS || uid === undefined) return undefined;
  const bus = path.posix.join(env.XDG_RUNTIME_DIR || `/run/user/${uid}`, "bus");
  if (!exists(bus)) return undefined;
  env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`;
  return env.DBUS_SESSION_BUS_ADDRESS;
}

export function openKeychain(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, run: Exec = realExec): IndexedKeychain {
  const dir = stateDir(home, env);
  let inner: Keychain;
  if (env.LOCKKEEPER_KEYCHAIN === "file") inner = new FileKeychain(path.join(dir, "secrets.json"));
  else if (platform === "darwin") inner = new MacKeychain(run);
  else if (platform === "win32") inner = new WindowsCredentialManager(run);
  else {
    // Children inherit process.env, so fix the bus there when this is the real environment.
    if (env === process.env) ensureSessionBus(env, process.getuid?.());
    inner = new SecretToolKeychain(run);
  }
  return new IndexedKeychain(inner, path.join(dir, "refs.json"));
}
