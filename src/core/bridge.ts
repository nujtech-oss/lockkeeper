// Copyright 2026 Nujtech
// SPDX-License-Identifier: Apache-2.0

/**
 * A stdio to Streamable HTTP bridge, for tools that cannot fetch headers at connect time.
 * The tool starts `lockkeeper bridge --url U --header K=V`; the bridge reads JSON-RPC lines on stdin,
 * POSTs each to the server with the keychain-backed headers, and writes replies (JSON or SSE) to stdout.
 * Follows the MCP Streamable HTTP transport: Accept both content types, keep Mcp-Session-Id, send
 * MCP-Protocol-Version after initialize, open a GET stream for server messages, DELETE the session at exit.
 * Legacy HTTP+SSE servers are not supported.
 */

export interface BridgeOptions {
  url: string;
  headers: Record<string, string>;
  write: (line: string) => void;
  log: (msg: string) => void;
  fetchImpl?: typeof fetch;
}

interface JsonRpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  result?: { protocolVersion?: string };
}

/** Splits an SSE byte stream into the `data` payloads of its events. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  let buf = "";
  let data: string[] = [];
  const reader = body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.search(/\r?\n/)) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + (buf[nl] === "\r" ? 2 : 1));
      if (line === "") {
        if (data.length) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (data.length) yield data.join("\n");
}

export class Bridge {
  private session: string | undefined;
  private protocol: string | undefined;
  private listening = false;
  private readonly f: typeof fetch;
  constructor(private readonly o: BridgeOptions) {
    // fetch refuses an address that holds a user and password; they belong in a header.
    const u = new URL(o.url);
    if (u.username || u.password) {
      const basic = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64");
      u.username = u.password = "";
      this.o = { ...o, url: u.href, headers: { Authorization: `Basic ${basic}`, ...o.headers } };
    }
    this.f = o.fetchImpl ?? fetch;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { ...this.o.headers, ...extra };
    if (this.session) h["Mcp-Session-Id"] = this.session;
    if (this.protocol) h["MCP-Protocol-Version"] = this.protocol;
    return h;
  }

  private emit(msg: unknown): void {
    const m = msg as JsonRpc;
    if (m && m.result && typeof m.result.protocolVersion === "string") this.protocol = m.result.protocolVersion;
    this.o.write(JSON.stringify(msg));
  }

  private emitText(text: string): void {
    if (!text.trim()) return;
    try {
      const v = JSON.parse(text) as unknown;
      for (const m of Array.isArray(v) ? v : [v]) this.emit(m);
    } catch {
      this.o.log(`ignored a reply that is not JSON: ${text.slice(0, 80)}`);
    }
  }

  private fail(id: JsonRpc["id"], message: string): void {
    this.o.log(message);
    if (id !== undefined && id !== null) this.o.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }));
  }

  /** Never follows a redirect to another host: fetch would send it the key headers too. */
  private async request(init: RequestInit): Promise<Response> {
    let url = this.o.url;
    for (let hop = 0; hop < 4; hop++) {
      const res = await this.f(url, { ...init, redirect: "manual" });
      const to = [301, 302, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (!to) return res;
      const next = new URL(to, url);
      if (next.origin !== new URL(url).origin) throw new Error(`it redirects to ${next.origin}, and the key is not sent there. If that is right, put the new address in mcp.yaml`);
      url = next.href;
    }
    throw new Error("too many redirects");
  }

  /** Sends one JSON-RPC line from the tool to the server. */
  async send(line: string): Promise<void> {
    if (!line.trim()) return;
    let msg: JsonRpc;
    try {
      msg = JSON.parse(line) as JsonRpc;
    } catch {
      this.o.log("ignored a line from the client that is not JSON");
      return;
    }
    let res: Response;
    try {
      res = await this.request({
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream" }),
        body: line,
      });
    } catch (e) {
      this.fail(msg.id, `Lockkeeper bridge: cannot reach ${new URL(this.o.url).host}: ${(e as Error).message}`);
      return;
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.session = sid;
    if (res.ok && msg.method === "notifications/initialized") void this.listen();
    if (res.status === 202 || res.status === 204) return;
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? " Check the key with: lockkeeper set <name>" : "";
      this.fail(msg.id, `Lockkeeper bridge: server answered ${res.status} ${res.statusText}.${hint}`);
      if (res.status === 404 && this.session) this.session = undefined; // session expired; client must re-initialize
      return;
    }
    const type = res.headers.get("content-type") ?? "";
    try {
      if (type.includes("text/event-stream") && res.body) for await (const d of sseData(res.body)) this.emitText(d);
      else this.emitText(await res.text());
    } catch (e) {
      this.fail(msg.id, `Lockkeeper bridge: the connection to ${new URL(this.o.url).host} broke: ${(e as Error).message}`);
    }
  }

  /** Optional GET stream for messages the server starts. 405 means the server has none. */
  private async listen(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    try {
      const res = await this.request({ method: "GET", headers: this.headers({ Accept: "text/event-stream" }) });
      if (res.ok && res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) for await (const d of sseData(res.body)) this.emitText(d);
    } catch {
      /* the GET stream is optional */
    }
    this.listening = false;
  }

  async close(): Promise<void> {
    if (!this.session) return;
    try {
      await this.request({ method: "DELETE", headers: this.headers() });
    } catch {
      /* best effort */
    }
  }
}
