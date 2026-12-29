// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { extractSecrets, isReference, mask, MissingSecretError, plainSettings, resolveTemplate, secretReason, secretRefs, specRefs, toLauncherTemplate, toSourceTemplate } from "../src/core/secrets";
import { GH, LIN } from "./helpers";

describe("templates", () => {
  it("finds refs in both spellings", () => {
    expect(secretRefs("Bearer ${secret:a/b} and {{secret:c}}")).toEqual(["a/b", "c"]);
  });
  it("converts between source and launcher spelling", () => {
    expect(toLauncherTemplate("x=${secret:a/b}")).toBe("x={{secret:a/b}}");
    expect(toSourceTemplate("x={{secret:a/b}}")).toBe("x=${secret:a/b}");
  });
  it("resolves and reports missing secrets", async () => {
    const lookup = async (r: string) => (r === "a" ? "1" : undefined);
    expect(await resolveTemplate("v=${secret:a}{{secret:a}}", lookup)).toBe("v=11");
    await expect(resolveTemplate("${secret:b}", lookup)).rejects.toBeInstanceOf(MissingSecretError);
  });
  it("lists every ref a spec uses", () => {
    expect(specRefs({ transport: "stdio", command: "x", args: ["${secret:a}"], env: { K: "${secret:b}" } }).sort()).toEqual(["a", "b"]);
  });
});

describe("detection", () => {
  it("knows common token shapes", () => {
    expect(secretReason("X", GH)).toBe("GitHub token");
    expect(secretReason("Authorization", `Bearer ${LIN}`)).toBe("Linear API key");
    expect(secretReason("Authorization", "Bearer abcdefghijkl")).toBe("Authorization header");
    expect(secretReason("ANY", "AKIAABCDEFGHIJKLMNOP")).toBe("AWS access key id");
  });
  it("flags secret-looking names but not URLs, paths, ids or flags", () => {
    expect(secretReason("MY_API_KEY", "abc123def456")).toBe("value of MY_API_KEY");
    expect(secretReason("AUTH_URL", "abc123def456")).toBeUndefined();
    expect(secretReason("CLIENT_ID", "abc123def456")).toBeUndefined();
    expect(secretReason("TOKEN_FILE", "/home/me/token")).toBeUndefined();
    expect(secretReason("API_KEY", "https://example.com")).toBeUndefined();
    expect(secretReason("TOKEN", "true")).toBeUndefined();
  });
  it("leaves references alone", () => {
    for (const v of ["${GITHUB_TOKEN}", "${env:X}", "${input:pat}", "$TOKEN", "Bearer ${API_KEY}", "${secret:a}"]) expect(isReference(v)).toBe(true);
    expect(secretReason("GITHUB_TOKEN", "${GITHUB_TOKEN}")).toBeUndefined();
  });
  it("masks", () => {
    expect(mask(GH)).toBe("ghp_…(40 chars)");
    expect(mask("short")).toBe("****");
  });
});

describe("keys people really put in MCP configs", () => {
  const args = (...a: string[]) => {
    const r = extractSecrets("s", { transport: "stdio", command: "x", args: a });
    return { args: r.spec.args, values: r.secrets.map((x) => x.value) };
  };
  it("connection strings, in arguments and under names that end in URL", () => {
    const pg = "postgresql://app:hunter2@db.example/shop";
    expect(args("-y", "pg-server", pg)).toEqual({ args: ["-y", "pg-server", "${secret:s/arg2}"], values: [pg] });
    expect(secretReason("DATABASE_URL", pg)).toBe("URL with a password");
    expect(secretReason("DB", "Server=x;User=y;Password=z1;")).toBe("connection string with a password");
    expect(secretReason("DATABASE_URL", "postgresql://db.example/shop")).toBeUndefined();
    expect(secretReason("DATABASE_URL", "postgresql://app:${PGPASSWORD}@db/shop")).toBeUndefined();
  });
  it("docker -e pairs and mcp-remote headers", () => {
    expect(args("run", "-e", `GITHUB_TOKEN=${GH}`, "-e", "LOG=debug", "img").args).toEqual(["run", "-e", "GITHUB_TOKEN=${secret:s/GITHUB_TOKEN}", "-e", "LOG=debug", "img"]);
    expect(args("https://x.example/mcp", "--header", "Authorization: Bearer abc123def")).toEqual({ args: ["https://x.example/mcp", "--header", "Authorization: Bearer ${secret:s/Authorization}"], values: ["abc123def"] });
    expect(args("--header", "X-Api-Key:${KEY}").values).toEqual([]);
  });
  it("keys inside JSON", () => {
    const v = '{"Authorization": "Bearer abc123def", "Notion-Version": "2025-01-01"}';
    expect(secretReason("OPENAPI_MCP_HEADERS", v)).toBe("Authorization header");
    expect(secretReason("CONFIG", '{"region":"eu"}')).toBeUndefined();
  });
  it("short names, short passwords, spaces and a leading slash", () => {
    for (const [k, v] of [["LK_KEY", "abc123"], ["X-Key", "abc123"], ["DB_PASS", "a b"], ["PGPASSWORD", "123456"], ["AWS_SECRET_ACCESS_KEY", "/aB3dEfGh+jK/lMn"], ["apiKey", "abc123"]] as const) expect(secretReason(k, v), k).toBeTruthy();
    for (const [k, v] of [["MAX_TOKENS", "4096"], ["MAX_OUTPUT_TOKENS", "64k-ish"], ["AUTH", "oauth"], ["MONKEY", "banana"], ["SSH_KEY", "/Users/me/.ssh/id"], ["PUBLIC_KEY", "abc123"], ["KEYBOARD", "qwerty"], ["PWD", "/home/me"]] as const) expect(secretReason(k, v), k).toBeUndefined();
  });
  it("addresses: encoded parameters, a password, and a random path", () => {
    const url = (u: string) => {
      const r = extractSecrets("s", { transport: "http", url: u });
      return [r.spec.url, r.secrets.map((x) => x.value)];
    };
    expect(url("https://x.example/mcp?key=a%2Bb%3D%3D&v=2")).toEqual(["https://x.example/mcp?key=${secret:s/key}&v=2", ["a%2Bb%3D%3D"]]);
    expect(url("https://me:pw@x.example/mcp")).toEqual(["https://me:${secret:s/password}@x.example/mcp", ["pw"]]);
    expect(url("https://x.example/s/aB3dEfGhIjKlMnOpQrStUvWx9/mcp")).toEqual(["https://x.example/s/${secret:s/url}/mcp", ["aB3dEfGhIjKlMnOpQrStUvWx9"]]);
    expect(url("https://x.example/api/very-long-name-of-a-public-endpoint/mcp")[1]).toEqual([]);
  });
  it("lists what stays readable", () => {
    expect(plainSettings({ transport: "stdio", command: "x", env: { LOG: "info", T: "${secret:a}" }, headers: { "X-Team": "t" } })).toEqual(["env LOG", "header X-Team"]);
  });
});

describe("extractSecrets", () => {
  it("moves env, header, arg and URL secrets to templates", () => {
    const r = extractSecrets("svc", {
      transport: "stdio",
      command: "npx",
      args: ["-y", "pkg", "--api-key", "abcdefgh12345678", `--token=${GH}`],
      env: { GITHUB_TOKEN: GH, LOG: "info" },
    });
    expect(r.spec.env).toEqual({ GITHUB_TOKEN: "${secret:svc/GITHUB_TOKEN}", LOG: "info" });
    expect(r.spec.args).toEqual(["-y", "pkg", "--api-key", "${secret:svc/api-key}", "--token=${secret:svc/token}"]);
    expect(r.secrets.map((s) => s.ref)).toEqual(["svc/GITHUB_TOKEN", "svc/api-key", "svc/token"]);
    const h = extractSecrets("lin", { transport: "http", url: "https://x.example/mcp?api_key=abcdefgh12345678&v=2", headers: { Authorization: `Bearer ${LIN}` } });
    expect(h.spec.headers).toEqual({ Authorization: "Bearer ${secret:lin/Authorization}" });
    expect(h.spec.url).toBe("https://x.example/mcp?api_key=${secret:lin/api_key}&v=2");
    expect(h.secrets.find((s) => s.ref === "lin/Authorization")?.value).toBe(LIN);
  });
  it("gives repeated keys distinct names", () => {
    const r = extractSecrets("s", { transport: "stdio", command: "x", args: ["--token", "abcdefgh1234", "--token", "zyxwvuts9876"] });
    expect(r.secrets.map((s) => s.ref)).toEqual(["s/token", "s/token-2"]);
  });
  it("does not change the input", () => {
    const spec = { transport: "stdio" as const, command: "x", env: { TOKEN: GH } };
    extractSecrets("s", spec);
    expect(spec.env.TOKEN).toBe(GH);
  });
});
