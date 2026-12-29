// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import * as vscode from "vscode";
import type { Risk } from "../core/risk";
import type { ToolPlan } from "../core/sync";
import { toolLabel } from "../core/tools";
import type { Finding, SourceServer } from "../core/types";

type Node = { label: string; description?: string; tooltip?: string; icon?: string; children?: Node[]; command?: vscode.Command };

class Tree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  protected roots: Node[] = [];
  set(nodes: Node[]): void {
    this.roots = nodes;
    this.changed.fire();
  }
  getTreeItem(n: Node): vscode.TreeItem {
    const item = new vscode.TreeItem(n.label, n.children?.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.description = n.description;
    item.tooltip = n.tooltip;
    item.command = n.command;
    if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon);
    return item;
  }
  getChildren(n?: Node): Node[] {
    return n ? (n.children ?? []) : this.roots;
  }
}

const KIND_ICON: Record<string, string> = { unchanged: "pass", add: "diff-added", update: "sync", replace: "lock", remove: "diff-removed", conflict: "warning", skip: "circle-slash" };

export class ServersTree extends Tree {
  show(servers: SourceServer[], plans: ToolPlan[]): void {
    if (!servers.length) {
      this.set([]); // the welcome text in package.json takes over
      return;
    }
    this.set(
      servers.map((s) => {
        const actions = plans.flatMap((p) => p.actions.filter((a) => a.server === s.name).map((a) => ({ p, a })));
        const pending = actions.filter(({ a }) => a.kind !== "unchanged").length;
        return {
          label: s.name,
          description: `${s.transport === "stdio" ? s.command : s.url}${pending ? `  ·  ${pending} to sync` : ""}`,
          icon: s.enabled ? (pending ? "sync" : "plug") : "circle-slash",
          children: actions.map(({ p, a }) => ({ label: toolLabel(p.tool), description: a.kind === "unchanged" ? "in sync" : a.detail, icon: KIND_ICON[a.kind], tooltip: p.file })),
        };
      }),
    );
  }
}

export class FindingsTree extends Tree {
  show(findings: Finding[], risks: Risk[], drift: ToolPlan[], more: { missing: string[]; backups: string[]; sourceErrors: string[] }): void {
    const nodes: Node[] = [];
    if (more.sourceErrors.length)
      nodes.push({ label: "mcp.yaml has a mistake", description: more.sourceErrors[0], tooltip: more.sourceErrors.join("\n"), icon: "error", command: { command: "lockkeeper.openSource", title: "Open mcp.yaml" } });
    for (const p of drift) if (p.error) nodes.push({ label: `${toolLabel(p.tool)}: config not readable`, description: p.error, tooltip: p.error, icon: "error" });
    if (more.missing.length)
      nodes.push({
        label: "Keys not in the keychain",
        description: String(more.missing.length),
        icon: "question",
        children: more.missing.map((ref) => ({ label: ref, description: "select to set it", icon: "key", command: { command: "lockkeeper.setSecret", title: "Set a secret", arguments: [ref] } })),
      });
    if (findings.length)
      nodes.push({
        label: "Plain-text keys",
        description: String(findings.length),
        icon: "key",
        children: findings.map((f) => ({ label: `${f.server} in ${toolLabel(f.tool)}`, description: f.location.replace(/^(env|headers)\./, ""), tooltip: `${f.location}: ${f.reason}, ${f.masked}\n${f.file}`, icon: "warning" })),
      });
    const conflicts = drift.flatMap((p) => p.actions.filter((a) => a.kind === "conflict").map((a) => ({ p, a })));
    if (conflicts.length)
      nodes.push({
        label: "Edited by hand",
        description: String(conflicts.length),
        icon: "edit",
        children: conflicts.map(({ p, a }) => ({ label: `${a.server} in ${toolLabel(p.tool)}`, description: a.detail, tooltip: p.file, icon: "warning" })),
      });
    if (risks.length)
      nodes.push({
        label: "Risky servers",
        description: String(risks.length),
        icon: "shield",
        children: risks.map((r) => ({ label: r.server, description: `${r.severity}: ${r.message}`, tooltip: r.message, icon: r.severity === "high" ? "error" : r.severity === "medium" ? "warning" : "info" })),
      });
    if (more.backups.length)
      nodes.push({ label: "Backups with old keys", description: `${more.backups.length}, select to delete`, tooltip: more.backups.join("\n"), icon: "history", command: { command: "lockkeeper.clean", title: "Delete backups" } });
    this.set(nodes.length ? nodes : [{ label: "Nothing to fix", icon: "pass" }]);
  }
}
