#!/usr/bin/env node
// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Bridge } from "./core/bridge";
import { atomicWrite, readText } from "./core/configFile";
import { defaultContext } from "./core/context";
import { planImport, storeSecrets } from "./core/importer";
import { openKeychain, stateDir } from "./core/keychain";
import { launch, parseRunArgs, resolveRun } from "./core/launcher";
import { assess } from "./core/risk";
import { findingsFor, scan } from "./core/scan";
import { MissingSecretError, plainSettings, REF_PATTERN, resolveTemplate, specRefs } from "./core/secrets";
import { helperNeedsShell } from "./core/render";
import { addServers, loadSource, projectSourcePath, sourcePath } from "./core/source";
import { apply, installLauncher, listBackups, plan, PROJECT_TOOLS, type ToolPlan } from "./core/sync";
import { TOOLS, toolLabel } from "./core/tools";
import { ALL_TOOLS, type ToolId } from "./core/types";

declare const __LOCKKEEPER_VERSION__: string;
const VERSION = typeof __LOCKKEEPER_VERSION__ === "string" ? __LOCKKEEPER_VERSION__ : "dev";

const HELP = `lockkeeper: one list of MCP servers, secrets in your OS keychain

  lockkeeper scan [--project DIR]   Every MCP server in every tool, and keys found in plain text
  lockkeeper import [--dry-run]     Copy servers into ~/.nujtech/mcp.yaml, keys into the keychain
  lockkeeper sync [--dry-run] [--force] [--tool ID] [--project DIR]
                                    Write mcp.yaml out to every tool; keys stay in the keychain.
                                    With --project, write DIR/.nujtech/mcp.yaml to the project's
                                    shared files (.mcp.json and others) with secret names only
  lockkeeper status [--project DIR] [--check]
                                    What sync would change, and entries edited by hand (drift).
                                    --check exits 1 when anything is out of sync (for CI)
  lockkeeper risk                   Servers that expose powerful tools to agents
  lockkeeper set NAME               Store a secret (typed hidden, or piped on stdin)
  lockkeeper rotate NAME            Replace an existing secret; servers pick it up at next start
  lockkeeper rm NAME                Delete a secret
  lockkeeper secrets                Secret names Lockkeeper manages, and whether each is present
  lockkeeper clean                  Delete the backups sync made of your tools' old configs
  lockkeeper doctor                 Check keychain, Node, launcher and tool folders
  lockkeeper --version              Print the version

  Used by tool configs, not by hand:
  lockkeeper run [--env K=V]... -- CMD ARGS   Start a local server with secrets in its environment
  lockkeeper bridge --url U [--header K=V]... Local bridge to a remote server, adding secret headers
  lockkeeper headers NAME                     Print a server's headers as JSON (Claude Code, Codex)

  Tools: ${ALL_TOOLS.join(", ")}
`;

process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
});

const ctx = defaultContext();
const keychain = openKeychain(ctx.home, ctx.platform, ctx.env);
const SOURCE = sourcePath(ctx.home, ctx.env);
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string): string[] => argv.flatMap((a, i) => (a === n && argv[i + 1] ? [argv[i + 1] as string] : []));
const say = (s = ""): void => {
  process.stdout.write(`${s}\n`);
};

function tools(): ToolId[] | undefined {
  const t = opt("--tool");
  for (const x of t) if (!ALL_TOOLS.includes(x as ToolId)) throw new Error(`unknown tool "${x}" (known: ${ALL_TOOLS.join(", ")})`);
  return t.length ? (t as ToolId[]) : undefined;
}

async function readSecretInput(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let s = "";
    for await (const chunk of stdin) s += String(chunk);
    return s.replace(/\r?\n$/, "");
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve, reject) => {
    let s = "";
    const onData = (b: Buffer) => {
      for (const ch of b.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stderr.write("\n");
          return resolve(s);
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          return reject(new Error("cancelled"));
        }
        if (ch === "\u007f" || ch === "\b") s = s.slice(0, -1);
        else s += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function loadSourceOrDie(file = SOURCE, shared = false) {
  const src = await loadSource(file, { shared });
  for (const w of src.warnings) process.stderr.write(`warning: ${w}\n`);
  if (src.errors.length) throw new Error(`${file}:\n  ${src.errors.join("\n  ")}`);
  return src;
}

function printPlans(plans: ToolPlan[]): number {
  let changes = 0;
  for (const p of plans) {
    const label = toolLabel(p.tool);
    if (!p.installed) {
      say(`${label}: not installed (${path.dirname(p.file)} not found), skipped`);
      continue;
    }
    if (p.error) {
      say(`${label}: ${p.error}`);
      continue;
    }
    say(`${label}  ${p.file}`);
    for (const a of p.actions) {
      if (a.kind !== "unchanged") changes++;
      say(`  ${a.kind.padEnd(9)} ${a.server}: ${a.detail}`);
    }
    if (p.unmanaged.length) say(`  not managed: ${p.unmanaged.join(", ")} (left as is; \`lockkeeper import\` adds them)`);
    for (const u of p.unsupported) say(`  unsupported: ${u}`);
  }
  return changes;
}

async function cmdScan(): Promise<void> {
  const r = await scan({ home: ctx.home, platform: ctx.platform, env: ctx.env, workspaces: opt("--project").map((p) => path.resolve(p)) });
  for (const f of r.files) {
    if (!f.exists) continue;
    const here = r.servers.filter((s) => s.file === f.file);
    say(`${toolLabel(f.tool)} (${f.scope})  ${f.file}${f.error ? `  [${f.error}]` : ""}`);
    for (const s of here) say(`  ${s.managed ? "locked " : "       "}${s.scope === "local" ? `${s.name}  [local: ${s.project}]` : s.name}`);
  }
  say();
  if (!r.findings.length) say("No plain-text keys found.");
  else {
    say(`${r.findings.length} plain-text key(s) found:`);
    for (const x of r.findings) say(`  ${toolLabel(x.tool)} / ${x.server} / ${x.location}: ${x.reason}, ${x.masked}`);
    say("\nRun `lockkeeper import` to move them into the keychain, then `lockkeeper sync`.");
    if (r.servers.some((s) => s.scope !== "user" && findingsFor(s).length)) say("Import takes the servers in your user settings. For keys in a project's files, see \"Project servers\" in the README.");
  }
}

async function cmdImport(): Promise<void> {
  const src = await loadSourceOrDie();
  const r = await scan({ home: ctx.home, platform: ctx.platform, env: ctx.env });
  const p = planImport(r.servers, src.servers);
  for (const n of p.notes) say(`note: ${n}`);
  if (!p.servers.length) return say("Nothing new to import.");
  for (const s of p.servers) say(`import ${s.name} (${s.targets.map(toolLabel).join(", ")})`);
  for (const s of p.secrets) say(`  keychain ${s.ref}  from ${s.from}`);
  const plain = p.servers.flatMap((s) => plainSettings(s).map((x) => `${s.name}: ${x}`));
  if (plain.length) say(`\nNot recognised as keys, so they stay readable in mcp.yaml:\n  ${plain.join("\n  ")}\nIf one is a key: run \`lockkeeper set NAME\`, then put \${secret:NAME} in its place in mcp.yaml before you sync.`);
  if (flag("--dry-run")) return say("\nDry run: nothing written.");
  const servers = await storeSecrets(p, keychain);
  await atomicWrite(SOURCE, addServers(src.text, servers));
  say(`\nWrote ${SOURCE} and ${p.secrets.length} secret(s) to ${keychain.kind}.`);
  say("The keys are still in the tools' own files. Run `lockkeeper sync` to replace them with keychain references.");
}

/** The first `lockkeeper` on PATH, or undefined. Project-scope entries launch through it. */
async function onPath(name: string): Promise<string | undefined> {
  const exts = ctx.platform === "win32" ? (ctx.env.PATHEXT ?? ".CMD;.EXE").split(";").filter(Boolean) : [""];
  for (const dir of (ctx.env.PATH ?? ctx.env.Path ?? "").split(path.delimiter).filter(Boolean))
    for (const e of exts) {
      const p = path.join(dir, name + e.toLowerCase());
      try {
        await fs.access(p);
        return p;
      } catch {
        /* keep looking */
      }
    }
  return undefined;
}

async function cmdSync(dry: boolean): Promise<void> {
  const project = opt("--project")[0];
  const dir = project ? path.resolve(project) : undefined;
  const file = dir ? projectSourcePath(dir) : SOURCE;
  const src = await loadSourceOrDie(file, !!dir);
  if (dir && !src.exists) throw new Error(`no ${file}. Create it with the same format as ~/.nujtech/mcp.yaml, using \${secret:name} for every key; it is meant to be committed.`);
  const missing: string[] = [];
  for (const s of src.servers) for (const ref of specRefs(s)) if ((await keychain.get(ref)) === undefined) missing.push(`${s.name}: ${ref}`);
  const plans = await plan(ctx, src.servers, { tools: tools(), force: flag("--force"), project: dir });
  if (dir) say(`Project ${dir} (shared files: ${PROJECT_TOOLS.map(toolLabel).join(", ")})\n`);
  const changes = printPlans(plans);
  const conflicts = plans.some((p) => p.actions.some((a) => a.kind === "conflict"));
  if (missing.length) say(`\nwarning: secrets not in the keychain yet (servers will fail to start):\n  ${missing.join("\n  ")}\n  Add each with: lockkeeper set NAME`);
  if (dir && !(await onPath("lockkeeper"))) say("\nwarning: `lockkeeper` is not on PATH. Project entries start servers through it: npm install -g lockkeeper");
  if (dry) {
    say(changes || conflicts ? "\nDry run: nothing written." : "\nEverything is in sync.");
    if (flag("--check") && (changes || conflicts)) process.exitCode = 1;
    return;
  }
  // Before the early return: after an upgrade the configs are unchanged but the launcher they point at is old.
  if (!dir && (await installLauncher(ctx, __filename))) say(`\nInstalled launcher at ${ctx.launcherPath}`);
  if (!changes) return say("\nEverything is in sync.");
  const res = await apply(ctx, plans);
  for (const w of res.written) say(`wrote ${w.file}${w.backup ? ` (backup: ${w.backup})` : ""}`);
  for (const f of res.failed) say(`not written ${f.file}: ${f.why}`);
  if (res.failed.length) process.exitCode = 1;
  if (!dir && res.written.some((w) => w.backup)) say("\nThe backups may hold your old keys in plain text. Once every tool works, delete them: lockkeeper clean");
  if (conflicts) say("\nSome entries were left alone; see `conflict` lines above.");
  if (dir) {
    const names = [...new Set(src.servers.filter((s) => s.enabled).flatMap((s) => specRefs(s)))].sort();
    say("\nThese files hold secret names only and can be committed.");
    say("Each teammate runs once: npm install -g lockkeeper");
    if (names.length) say(`and stores the keys in their own keychain:\n  ${names.map((n) => `lockkeeper set ${n}`).join("\n  ")}`);
  }
  say("Restart each tool, or reload its MCP servers, to pick up the change.");
}

async function cmdRisk(): Promise<void> {
  const src = await loadSourceOrDie();
  const r = await scan({ home: ctx.home, platform: ctx.platform, env: ctx.env });
  const unattended = !!(await readText(path.join(ctx.env.LAMPLIGHTER_HOME || path.join(ctx.home, ".lamplighter"), "registry.json")).catch(() => undefined));
  const seen = new Set<string>();
  const all = [...src.servers.map((s) => ({ name: s.name, spec: s as typeof s })), ...r.servers.filter((s) => !s.managed).map((s) => ({ name: s.name, spec: s.spec }))];
  let n = 0;
  for (const s of all) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    for (const x of assess(s.name, s.spec, { unattended })) {
      n++;
      say(`${x.severity.padEnd(6)} ${x.server}: ${x.message}`);
    }
  }
  if (!n) say("No risky servers found.");
}

async function cmdSecrets(): Promise<void> {
  const src = await loadSource(SOURCE);
  const used = new Map<string, string[]>();
  for (const s of src.servers) for (const r of specRefs(s)) used.set(r, [...(used.get(r) ?? []), s.name]);
  const names = [...new Set([...(await keychain.list()), ...used.keys()])].sort();
  if (!names.length) return say("No secrets yet.");
  for (const n of names) {
    const present = (await keychain.get(n)) !== undefined;
    say(`${present ? "ok     " : "MISSING"} ${n}${used.has(n) ? `  (used by ${used.get(n)?.join(", ")})` : "  (not used by any server)"}`);
  }
}

async function cmdDoctor(): Promise<void> {
  let problems = 0;
  const bad = (m: string) => {
    problems++;
    say(`  problem: ${m}`);
  };
  say(`lockkeeper:  ${VERSION}`);
  const src = await loadSource(SOURCE);
  say(`source list: ${SOURCE}${src.exists ? `, ${src.servers.length} server(s)` : " (not created yet; run lockkeeper import)"}`);
  for (const e of src.errors) bad(e);
  for (const w of src.warnings) say(`  warning: ${w}`);
  say(`state:       ${stateDir(ctx.home, ctx.env)}`);
  say(`keychain:    ${keychain.kind}`);
  if (ctx.env.LOCKKEEPER_KEYCHAIN === "file") say("  warning: secrets are in a plain file. Use this only for tests and CI.");
  if (ctx.platform === "linux" && ctx.env.LOCKKEEPER_KEYCHAIN !== "file" && !(await onPath("secret-tool"))) bad("secret-tool not found. Install libsecret-tools (Debian, Ubuntu) or libsecret (Fedora, Arch).");
  try {
    await keychain.set("lockkeeper/doctor-check", "ok");
    const ok = (await keychain.get("lockkeeper/doctor-check")) === "ok";
    await keychain.delete("lockkeeper/doctor-check");
    if (ok) say("  write, read and delete: ok");
    else bad("keychain write then read did not return the value");
  } catch (e) {
    bad(`keychain write and read failed (${(e as Error).message})`);
  }
  for (const s of src.servers)
    for (const ref of specRefs(s)) if ((await keychain.get(ref).catch(() => undefined)) === undefined) bad(`${s.name} needs secret ${ref}; add it with: lockkeeper set ${ref}`);
  say(`node:        ${ctx.nodePath} (v${process.versions.node})`);
  if (Number(process.versions.node.split(".")[0]) < 20) bad("Node 20 or later is needed");
  if (/[\\/](\.nvm|\.fnm|fnm|\.volta|\.asdf|mise)[\\/]/.test(ctx.nodePath)) say("  warning: this Node comes from a version manager. Tool configs point at this exact path; re-run sync after you switch or remove it.");
  let launcher = "not installed (sync installs it)";
  try {
    const [a, b] = await Promise.all([fs.readFile(ctx.launcherPath), fs.readFile(__filename)]);
    launcher = a.equals(b) ? "installed, current" : "installed, older than this lockkeeper (run lockkeeper sync)";
  } catch {
    /* not installed */
  }
  say(`launcher:    ${ctx.launcherPath}, ${launcher}`);
  if (helperNeedsShell(ctx)) say("  warning: the Node or launcher path has spaces or special characters. Claude Code runs headersHelper through a shell, so it works there; if Codex reports that the headers helper failed, see docs/TESTING.md (Codex helper).");
  const bin = await onPath("lockkeeper");
  say(`on PATH:     ${bin ?? "no (needed only for project-scope sync: npm install -g lockkeeper)"}`);
  for (const t of ALL_TOOLS) {
    const f = TOOLS[t].userFile(ctx.home, ctx.platform, ctx.env);
    try {
      say(`${toolLabel(t).padEnd(15)} ${(await readText(f)) !== undefined ? "found  " : "absent "} ${f}`);
    } catch (e) {
      bad((e as Error).message);
    }
  }
  const old = await listBackups(ctx);
  if (old.length) say(`backups:     ${old.length} file(s) from before earlier syncs, which may hold keys in plain text. Delete them with: lockkeeper clean`);
  say(problems ? `\n${problems} problem(s) found.` : "\nNo problems found.");
  if (problems) process.exitCode = 1;
}

async function cmdHeaders(name: string): Promise<void> {
  const file = opt("--source")[0] ?? SOURCE;
  const src = await loadSource(file);
  const s = src.servers.find((x) => x.name === name);
  if (!s) throw new Error(`no server "${name}" in ${file}`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.headers ?? {})) out[k] = await resolveTemplate(v, (r) => keychain.get(r));
  process.stdout.write(JSON.stringify(out));
}

async function cmdBridge(): Promise<void> {
  const rest = argv.slice(1);
  let url = "";
  const headers: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--url") url = rest[++i] ?? "";
    else if (rest[i] === "--header") {
      const kv = rest[++i] ?? "";
      const eq = kv.indexOf("=");
      if (eq > 0) headers[kv.slice(0, eq)] = kv.slice(eq + 1);
    }
  }
  if (!url) throw new Error("bridge needs --url");
  const lookup = (r: string) => keychain.get(r);
  url = await resolveTemplate(url, lookup);
  for (const k of Object.keys(headers)) headers[k] = await resolveTemplate(headers[k] as string, lookup);
  const bridge = new Bridge({ url, headers, write: (l) => process.stdout.write(`${l}\n`), log: (m) => process.stderr.write(`${m}\n`) });
  let buf = "";
  const pending: Promise<void>[] = [];
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buf += String(chunk);
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      pending.push(bridge.send(line));
    }
  }
  if (buf.trim()) pending.push(bridge.send(buf));
  await Promise.allSettled(pending);
  await bridge.close();
  process.exit(0);
}

async function main(): Promise<void> {
  const cmd = argv[0];
  switch (cmd) {
    case "scan":
      return cmdScan();
    case "import":
      return cmdImport();
    case "sync":
      return cmdSync(flag("--dry-run"));
    case "status":
    case "drift":
      return cmdSync(true);
    case "risk":
      return cmdRisk();
    case "set": {
      const ref = argv[1];
      if (!ref || !REF_PATTERN.test(ref)) throw new Error("usage: lockkeeper set NAME   (letters, digits, . _ - and /)");
      const v = await readSecretInput(`Value for ${ref}: `);
      if (!v) throw new Error("empty value; nothing stored");
      await keychain.set(ref, v);
      return say(`Stored ${ref} in ${keychain.kind}.`);
    }
    case "rotate": {
      const ref = argv[1];
      if (!ref || !REF_PATTERN.test(ref)) throw new Error("usage: lockkeeper rotate NAME");
      if ((await keychain.get(ref)) === undefined) throw new Error(`${ref} is not in the keychain yet; use: lockkeeper set ${ref}`);
      const v = await readSecretInput(`New value for ${ref}: `);
      if (!v) throw new Error("empty value; the old key is unchanged");
      await keychain.set(ref, v);
      return say(`Replaced ${ref}. Servers read it when they start: restart the ones that use it, or reload MCP servers in each tool.`);
    }
    case "--version":
    case "-v":
    case "version":
      return say(VERSION);
    case "rm":
      if (!argv[1]) throw new Error("usage: lockkeeper rm NAME");
      return say((await keychain.delete(argv[1])) ? `Deleted ${argv[1]}.` : `${argv[1]} was not in the keychain.`);
    case "clean": {
      const old = await listBackups(ctx);
      for (const f of old) await fs.rm(f, { force: true });
      return say(old.length ? `Deleted ${old.length} backup(s) of tool configs.` : "No backups to delete.");
    }
    case "secrets":
      return cmdSecrets();
    case "doctor":
      return cmdDoctor();
    case "headers":
      if (!argv[1]) throw new Error("usage: lockkeeper headers NAME");
      return cmdHeaders(argv[1]);
    case "bridge":
      return cmdBridge();
    case "run": {
      const r = await resolveRun(parseRunArgs(argv.slice(1)), (ref) => keychain.get(ref));
      process.exit(await launch(r.command, r.args, r.env));
      return;
    }
    case "path":
      return say(SOURCE);
    default:
      process.stdout.write(HELP);
      if (cmd && cmd !== "help" && cmd !== "--help" && cmd !== "-h") process.exitCode = 1;
  }
}

main().catch((e: unknown) => {
  const err = e as Error;
  process.stderr.write(`Lockkeeper: ${err.message}\n`);
  process.exit(err instanceof MissingSecretError ? 78 : 1);
});
