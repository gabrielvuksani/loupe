import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startBridge } from "../src/ws-bridge";
import { startHttpMcp } from "../src/http-mcp";
import { createSelectionStore } from "../src/selection-store";
import { packet, Panel, portOf } from "./helpers/daemon";

let server: http.Server;
let port = 0;
const store = createSelectionStore();
beforeEach(async () => {
  store.set(null);
  server = startHttpMcp(0, store);
  port = await portOf(server);
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => void server.close(() => r()));
});

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
const json = { "content-type": "application/json", accept: "application/json, text/event-stream" };
function request(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d)).on("end", () => done({ status: res.statusCode!, body: text }));
    });
    req.on("error", fail).end(body);
  });
}

describe("the HTTP endpoint agents connect to", () => {
  it("gives an agent what the panel selected, over two real connections", async () => {
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const bridge = startBridge(0, store);
    const panel = (await Panel.open(await portOf(bridge)))!;
    await panel.ask({ id: 1, type: "select", packet, request: "make it blue" });
    const result = await client.callTool({ name: "loupe_get_selection", arguments: {} });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(text).toMatch(/main > button[\s\S]*User request: make it blue/);
    panel.socket.terminate();
    await client.close();
    await new Promise<void>((r) => void bridge.close(() => r()));
  });

  it("answers a health check", async () => {
    expect(await request("GET", "/health")).toMatchObject({ status: 200, body: expect.stringContaining('"service":"loupe"') });
  });

  it("refuses browsers, and names that are not this computer, on every path", async () => {
    for (const path of ["/health", "/mcp"]) {
      expect((await request("GET", path, { origin: "https://evil.example" })).status).toBe(403);
      expect((await request("GET", path, { host: `evil.rebind:${port}` })).status).toBe(403);
    }
    expect((await request("GET", "/health", { host: `localhost:${port}` })).status).toBe(200);
  });

  it("answers 404 to a session it does not know, so the agent starts a new one, and 400 to none at all", async () => {
    const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const stale = { ...json, "mcp-session-id": "from-before-the-restart" };
    expect((await request("POST", "/mcp", stale, list)).status).toBe(404);
    expect((await request("GET", "/mcp", stale)).status).toBe(404);
    expect((await request("DELETE", "/mcp", stale)).status).toBe(404);
    expect((await request("POST", "/mcp", json, list)).status).toBe(400);
  });

  it("refuses a body that is too big and stops reading it", async () => {
    let sent = 0;
    const status = await new Promise<number>((done) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/mcp", headers: json }, (res) => done(res.statusCode!));
      req.on("error", () => {});
      const chunk = Buffer.alloc(500_000, 97);
      const push = (): void => {
        if (sent >= 60_000_000 || req.destroyed) return;
        sent += chunk.length;
        req.write(chunk, () => setImmediate(push));
      };
      push();
    });
    expect(status).toBe(413);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toBeLessThan(60_000_000);
    expect((await request("GET", "/health")).status).toBe(200);
  });

  it("reads characters split across packets, and answers 400 to broken JSON", async () => {
    const named = JSON.stringify({ ...initialize, params: { ...initialize.params, clientInfo: { name: "\u{1F50D}".repeat(50_000), version: "0" } } });
    expect((await request("POST", "/mcp", json, named)).status).toBe(200);
    expect((await request("POST", "/mcp", json, "{nope")).status).toBe(400);
  });
});
