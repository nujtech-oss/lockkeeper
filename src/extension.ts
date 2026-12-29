// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { atomicWrite } from "./core/configFile";
import { defaultContext } from "./core/context";
import { planImport, storeSecrets } from "./core/importer";
import { openKeychain } from "./core/keychain";
import { findNode } from "./core/node";
import { assess } from "./core/risk";
import { scan } from "./core/scan";
import { plainSettings, REF_PATTERN, specRefs } from "./core/secrets";
import { addServers, loadSource, projectSourcePath, SOURCE_HEADER, sourcePath } from "./core/source";
import { apply, type ApplyResult, installLauncher, listBackups, plan } from "./core/sync";
import type { Context, SourceServer } from "./core/types";
import { FindingsTree, ServersTree } from "./views/trees";

export function activate(context: vscode.ExtensionContext): void {
  const servers = new ServersTree();
  const findings = new FindingsTree();
  context.subscriptions.push(vscode.window.registerTreeDataProvider("lockkeeper.servers", servers), vscode.window.registerTreeDataProvider("lockkeeper.findings", findings));

  let ctx: Context = defaultContext("node");
  const keychain = openKeychain(ctx.home, ctx.platform, ctx.env);
  const source = sourcePath(ctx.home, ctx.env);
  const cli = path.join(context.extensionPath, "out", "cli.js");
  const workspaces = () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);

  // Looking for Node can start a login shell, so one answer is kept until the setting changes.
  let node: ReturnType<typeof findNode> | undefined;
  async function resolveNode(): Promise<boolean> {
    node ??= findNode({ configured: vscode.workspace.getConfiguration("lockkeeper").get<string>("nodePath") || undefined, platform: ctx.platform, env: ctx.env, home: ctx.home });
    const found = await node;
    if (found) ctx = defaultContext(found.path);
    else node = undefined;
    return !!found;
  }

  async function context2(): Promise<Context | undefined> {
    if (!(await resolveNode())) {
      void vscode.window.showErrorMessage("Lockkeeper needs Node 20 or later to launch MCP servers. Install Node, or set lockkeeper.nodePath to one.");
      return undefined;
    }
    return ctx;
  }

  async function refresh(): Promise<void> {
    await resolveNode();
    const src = await loadSource(source);
    const r = await scan({ home: ctx.home, platform: ctx.platform, env: ctx.env, workspaces: workspaces() });
    const plans = await plan(ctx, src.servers);
    servers.show(src.servers, plans);
    const risks = src.servers.flatMap((s) => assess(s.name, s));
    findings.show(r.findings, risks, plans, { missing: await missingKeys(src.servers), backups: await listBackups(ctx), sourceErrors: src.errors });
  }

  async function missingKeys(list: SourceServer[]): Promise<string[]> {
    const refs = [...new Set(list.filter((s) => s.enabled).flatMap((s) => specRefs(s)))].sort();
    const have = await Promise.all(refs.map((r) => keychain.get(r).catch(() => undefined)));
    return refs.filter((_, i) => have[i] === undefined);
  }

  function reportFailed(res: ApplyResult): void {
    if (res.failed.length) void vscode.window.showErrorMessage(`Lockkeeper left ${res.failed.length} file(s) as they were. ${res.failed.map((f) => `${f.file}: ${f.why}`).join("; ")}`);
  }

  async function askForKeys(names: string[], sentence: string): Promise<void> {
    if (!names.length) return;
    const go = await vscode.window.showWarningMessage(`${sentence} ${names.join(", ")}. Servers that use them will not start until you do.`, "Set a key");
    if (go) await vscode.commands.executeCommand("lockkeeper.setSecret", names[0]);
  }

  const run = (fn: (arg?: unknown) => Promise<void>) => async (arg?: unknown) => {
    try {
      await fn(arg);
    } catch (e) {
      void vscode.window.showErrorMessage(`Lockkeeper: ${(e as Error).message}`);
    }
    await refresh().catch(() => undefined);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("lockkeeper.refresh", run(async () => undefined)),
    vscode.commands.registerCommand(
      "lockkeeper.import",
      run(async () => {
        const src = await loadSource(source);
        if (src.errors.length) throw new Error(`mcp.yaml has a mistake: ${src.errors.join("; ")}`);
        const r = await scan({ home: ctx.home, platform: ctx.platform, env: ctx.env });
        const p = planImport(r.servers, src.servers);
        if (!p.servers.length) {
          void vscode.window.showInformationMessage("Lockkeeper: nothing new to import.");
          return;
        }
        const plain = p.servers.flatMap((s) => plainSettings(s).map((x) => `${s.name}: ${x}`));
        const ok = await vscode.window.showWarningMessage(
          `Import ${p.servers.length} server(s) and move ${p.secrets.length} key(s) into ${keychain.kind}?`,
          { modal: true, detail: p.servers.map((s) => s.name).join(", ") + (plain.length ? `\n\nNot recognised as keys, so they stay readable in mcp.yaml: ${plain.join(", ")}` : "") },
          "Import",
        );
        if (ok !== "Import") return;
        const added = await storeSecrets(p, keychain);
        await atomicWrite(source, addServers(src.text, added));
        await refresh(); // the question below can wait unanswered in the notification list
        const next = await vscode.window.showInformationMessage("Imported. Sync now to remove the plain-text keys from each tool's file?", "Sync", "Later");
        if (next === "Sync") await vscode.commands.executeCommand("lockkeeper.sync");
      }),
    ),
    vscode.commands.registerCommand(
      "lockkeeper.sync",
      run(async () => {
        const c = await context2();
        if (!c) return;
        const src = await loadSource(source);
        if (src.errors.length) throw new Error(src.errors.join("; "));
        const plans = await plan(c, src.servers);
        // First, and even with nothing to write: after an upgrade the configs still start the old copy.
        await installLauncher(c, cli);
        const changes = plans.flatMap((p) => p.actions.filter((a) => ["add", "update", "replace", "remove"].includes(a.kind)));
        if (!changes.length) {
          void vscode.window.showInformationMessage("Lockkeeper: everything is in sync.");
          return;
        }
        const ok = await vscode.window.showWarningMessage(`Write ${changes.length} change(s) to your tools' MCP configs? Each file is backed up first.`, { modal: true }, "Sync");
        if (ok !== "Sync") return;
        const res = await apply(c, plans);
        reportFailed(res);
        if (res.written.length) void vscode.window.showInformationMessage(`Lockkeeper: updated ${res.written.length} file(s). Reload each tool's MCP servers to pick it up. Once they work, delete the backups: they may hold your old keys.`);
        void askForKeys(await missingKeys(src.servers), "These keys are not in the keychain yet:");
      }),
    ),
    vscode.commands.registerCommand(
      "lockkeeper.syncProject",
      run(async () => {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const pick = folders.length > 1 ? await vscode.window.showWorkspaceFolderPick({ placeHolder: "Project to sync" }) : folders[0];
        if (!pick) return;
        const dir = pick.uri.fsPath;
        const file = projectSourcePath(dir);
        const src = await loadSource(file, { shared: true });
        if (!src.exists) {
          const make = await vscode.window.showInformationMessage(`No ${path.relative(dir, file)} in this project yet. Create one?`, "Create", "Cancel");
          if (make !== "Create") return;
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, `${SOURCE_HEADER}# This file is shared with the project: use \${secret:name} for every key.\nversion: 1\nservers: {}\n`);
          await vscode.window.showTextDocument(vscode.Uri.file(file));
          return;
        }
        if (src.errors.length) throw new Error(src.errors.join("; "));
        const plans = await plan(ctx, src.servers, { project: dir });
        const changes = plans.flatMap((p) => p.actions.filter((a) => ["add", "update", "replace", "remove"].includes(a.kind)));
        if (!changes.length) {
          void vscode.window.showInformationMessage("Lockkeeper: the project's MCP files are in sync.");
          return;
        }
        const files = [...new Set(plans.filter((p) => p.actions.length).map((p) => path.relative(dir, p.file)))].join(", ");
        const ok = await vscode.window.showWarningMessage(`Write ${changes.length} change(s) to ${files}? They hold secret names only and can be committed.`, { modal: true }, "Sync");
        if (ok !== "Sync") return;
        const res = await apply(ctx, plans);
        reportFailed(res);
        if (res.written.length) void vscode.window.showInformationMessage(`Lockkeeper: updated ${res.written.length} project file(s). Teammates need \`npm install -g lockkeeper\` and their own keys (lockkeeper set NAME).`);
      }),
    ),
    vscode.commands.registerCommand(
      "lockkeeper.openSource",
      run(async () => {
        try {
          await fs.access(source);
        } catch {
          await fs.mkdir(path.dirname(source), { recursive: true, mode: 0o700 });
          await fs.writeFile(source, `${SOURCE_HEADER}version: 1\nservers: {}\n`, { mode: 0o600 });
        }
        await vscode.window.showTextDocument(vscode.Uri.file(source));
      }),
    ),
    vscode.commands.registerCommand(
      "lockkeeper.setSecret",
      run(async (name?: unknown) => {
        const ref = typeof name === "string" ? name : await vscode.window.showInputBox({ prompt: "Secret name, e.g. github/GITHUB_TOKEN", validateInput: (v) => (REF_PATTERN.test(v) ? undefined : "Use letters, digits, . _ - and /") });
        if (!ref) return;
        const value = await vscode.window.showInputBox({ prompt: `Value for ${ref}`, password: true, ignoreFocusOut: true });
        if (!value) return;
        await keychain.set(ref, value);
        void vscode.window.showInformationMessage(`Stored ${ref} in ${keychain.kind}.`);
      }),
    ),
    vscode.commands.registerCommand(
      "lockkeeper.clean",
      run(async () => {
        const old = await listBackups(ctx);
        if (!old.length) {
          void vscode.window.showInformationMessage("Lockkeeper: no backups to delete.");
          return;
        }
        const ok = await vscode.window.showWarningMessage(`Delete ${old.length} backup(s) of your tools' configs?`, { modal: true, detail: "They may hold your old keys in plain text. Check first that every tool still starts its servers." }, "Delete");
        if (ok === "Delete") for (const f of old) await fs.rm(f, { force: true });
      }),
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("lockkeeper.nodePath")) return;
      node = undefined;
      void refresh().catch(() => undefined);
    }),
    vscode.workspace.onDidSaveTextDocument((d) => {
      if (d.uri.fsPath === source) void refresh().catch(() => undefined);
    }),
  );
  void run(async () => undefined)();
}

export function deactivate(): void {}
