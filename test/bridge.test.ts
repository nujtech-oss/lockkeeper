// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { Bridge, sseData } from "../src/core/bridge";

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const part of text.match(/[\s\S]{1,7}/g) ?? []) c.enqueue(new TextEncoder().encode(part));
      c.close();
    },
  });
}

function server(handler: (req: { method: string; headers: Record<string, string>; body?: string }) => Response) {
  const seen: Array<{ method: string; headers: Record<string, string>; body?: string }> = [];
  const f = (async (_url: string, init: RequestInit) => {
    const req = { method: init.method as string, headers: init.headers as Record<string, string>, body: init.body as string | undefined };
    seen.push(req);
    return handler(req);
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe("sseData", () => {
  it("joins multi-line data and splits events across chunks", async () => {
    const out: string[] = [];
    for await (const d of sseData(stream("event: message\ndata: {\"a\":\ndata: 1}\n\n: comment\ndata: {\"b\":2}\r\n\r\n"))) out.push(d);
    expect(out).toEqual(['{"a":\n1}', '{"b":2}']);
  });
});

describe("Bridge", () => {
  it("adds secret headers, keeps the session and protocol version, and relays JSON and SSE replies", async () => {
    const s = server((req) => {
      const msg = JSON.parse(req.body ?? "{}") as { id?: number; method: string };
      if (msg.method === "initialize")
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25" } }), { headers: { "content-type": "application/json", "mcp-session-id": "S1" } });
      if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (req.method === "GET") return new Response(null, { status: 405 });
      return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const out: string[] = [];
    const b = new Bridge({ url: "https://mcp.example/mcp", headers: { Authorization: "Bearer k" }, write: (l) => out.push(l), log: () => undefined, fetchImpl: s.f });
    await b.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    await b.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    await b.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    await b.close();
    expect(out.map((l) => (JSON.parse(l) as { id: number }).id)).toEqual([1, 2]);
    expect(s.seen[0]?.headers).toMatchObject({ Authorization: "Bearer k", Accept: "application/json, text/event-stream" });
    const list = s.seen.find((r) => r.body?.includes("tools/list"));
    expect(list?.headers).toMatchObject({ "Mcp-Session-Id": "S1", "MCP-Protocol-Version": "2025-11-25" });
    expect(s.seen.at(-1)?.method).toBe("DELETE");
  });
  it("answers requests with a JSON-RPC error when the server rejects the key", async () => {
    const s = server(() => new Response("no", { status: 401, statusText: "Unauthorized" }));
    const out: string[] = [];
    const logs: string[] = [];
    const b = new Bridge({ url: "https://x/mcp", headers: {}, write: (l) => out.push(l), log: (m) => logs.push(m), fetchImpl: s.f });
    await b.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }));
    await b.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" }));
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] as string)).toMatchObject({ id: 7, error: { code: -32000 } });
    expect(logs[0]).toMatch(/401/);
    expect(logs.join()).not.toContain("Bearer");
  });
  it("follows a redirect on the same host and never sends the key to another", async () => {
    const asked: string[] = [];
    const go = async (to: string) => {
      const out: string[] = [];
      const f = (async (url: string) => {
        asked.push(url);
        return url === "https://a.example/mcp" ? new Response(null, { status: 307, headers: { location: to } }) : new Response('{"jsonrpc":"2.0","id":1,"result":{}}');
      }) as unknown as typeof fetch;
      await new Bridge({ url: "https://a.example/mcp", headers: { "X-Key": "k" }, write: (l) => out.push(l), log: () => undefined, fetchImpl: f }).send('{"jsonrpc":"2.0","id":1,"method":"x"}');
      return out[0];
    };
    expect(await go("/mcp/")).toContain('"result"');
    expect(await go("https://evil.example/mcp")).toMatch(/redirects to https:\/\/evil\.example, and the key is not sent/);
    expect(asked).toEqual(["https://a.example/mcp", "https://a.example/mcp/", "https://a.example/mcp"]);
  });
  it("listens for the server's own messages after a 202, and answers when a stream breaks", async () => {
    const s = server((req) => {
      if (req.method === "GET") return new Response('data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n', { headers: { "content-type": "text/event-stream" } });
      if (req.body?.includes("initialized")) return new Response(null, { status: 202 });
      return new Response(new ReadableStream({ start: (c) => c.error(new Error("reset")) }), { headers: { "content-type": "text/event-stream" } });
    });
    const out: string[] = [];
    const b = new Bridge({ url: "https://x/mcp", headers: {}, write: (l) => out.push(l), log: () => undefined, fetchImpl: s.f });
    await b.send('{"jsonrpc":"2.0","method":"notifications/initialized"}');
    await expect.poll(() => out.join()).toContain("list_changed");
    await b.send('{"jsonrpc":"2.0","id":7,"method":"tools/list"}');
    expect(out.at(-1)).toMatch(/"id":7.*broke: reset/);
  });
});
