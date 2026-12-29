// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { planImport, storeSecrets } from "../src/core/importer";
import type { FoundServer, ServerSpec, ToolId } from "../src/core/types";
import { GH } from "./helpers";

const found = (tool: ToolId, name: string, spec: ServerSpec, extra: Partial<FoundServer> = {}): FoundServer => ({ tool, file: `/${tool}`, scope: "user", name, spec, raw: {}, managed: false, notes: [], ...extra });
const gh = (token: string): ServerSpec => ({ transport: "stdio", command: "npx", args: ["-y", "gh"], env: { GITHUB_TOKEN: token } });

describe("storeSecrets", () => {
  it("never replaces a different key that is already stored", async () => {
    const other = `${GH.slice(0, -1)}X`;
    const stored = new Map([["github/GITHUB_TOKEN", other]]);
    const keychain = { get: async (r: string) => stored.get(r), set: async (r: string, v: string) => void stored.set(r, v) };
    const p = planImport([found("cursor", "github", gh(GH))], []);
    const servers = await storeSecrets(p, keychain);
    expect(stored).toEqual(new Map([["github/GITHUB_TOKEN", other], ["github/GITHUB_TOKEN-2", GH]]));
    expect(servers[0]?.env?.GITHUB_TOKEN).toBe("${secret:github/GITHUB_TOKEN-2}");
    // The same key again keeps its name.
    expect((await storeSecrets(p, { ...keychain, get: async () => GH }))[0]?.env?.GITHUB_TOKEN).toBe("${secret:github/GITHUB_TOKEN}");
  });
});

describe("planImport", () => {
  it("merges the same server from several tools into one entry and one secret", () => {
    const p = planImport([found("cursor", "github", gh(GH)), found("claude-code", "github", gh(GH))], []);
    expect(p.servers).toEqual([expect.objectContaining({ name: "github", targets: ["claude-code", "cursor"], env: { GITHUB_TOKEN: "${secret:github/GITHUB_TOKEN}" } })]);
    expect(p.secrets).toEqual([expect.objectContaining({ ref: "github/GITHUB_TOKEN", value: GH })]);
  });
  it("keeps different servers with the same name apart", () => {
    const other = `${GH.slice(0, -1)}X`;
    const p = planImport([found("claude-code", "github", gh(GH)), found("cursor", "github", gh(other))], []);
    expect(p.servers.map((s) => s.name)).toEqual(["github", "github-cursor"]);
    expect(p.secrets.map((s) => [s.ref, s.value])).toEqual([["github/GITHUB_TOKEN", GH], ["github-cursor/GITHUB_TOKEN", other]]);
    expect(p.servers[1]?.env?.GITHUB_TOKEN).toBe("${secret:github-cursor/GITHUB_TOKEN}");
    expect(p.notes.join()).toMatch(/differs between tools/);
  });
  it("skips names already in mcp.yaml, project scopes, and cleans names", () => {
    const p = planImport(
      [found("cursor", "github", gh(GH)), found("cursor", "My Server!", { transport: "http", url: "https://x" }), found("claude-code", "proj", gh(GH), { scope: "project" })],
      [{ name: "github", transport: "stdio", command: "x", targets: [], enabled: true }],
    );
    expect(p.servers.map((s) => s.name)).toEqual(["My-Server"]);
    expect(p.secrets).toEqual([]);
  });
  it("re-imports Lockkeeper-written entries without new secrets", () => {
    const p = planImport([found("cursor", "github", { transport: "stdio", command: "npx", env: { GITHUB_TOKEN: "${secret:github/GITHUB_TOKEN}" } }, { managed: true })], []);
    expect(p.servers[0]?.env?.GITHUB_TOKEN).toBe("${secret:github/GITHUB_TOKEN}");
    expect(p.secrets).toEqual([]);
  });
});
