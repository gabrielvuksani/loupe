import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
  type Server as HttpServer,
} from "node:http";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "./mcp-server";
import { askedLocally } from "./local-only";
import { createSelectionStore, type SelectionStore } from "./selection-store";

export const DEFAULT_HTTP_PORT = 8792;

// A single user never has dozens of live agent sessions, so cap the map. This
// keeps a long-running daemon from accumulating dead sessions left by agents
// that dropped their connection without sending a DELETE.
const MAX_SESSIONS = 32;
const MAX_BODY_BYTES = 4_000_000;

// One MCP endpoint for every agent on this computer. They share one selection store with the
// browser panel, so an agent gets exactly what was picked there.
export function startHttpMcp(
  port: number = DEFAULT_HTTP_PORT,
  store: SelectionStore = createSelectionStore(),
): HttpServer {
  // One transport (and Server) per MCP session, routed by the mcp-session-id
  // header. Stateful sessions keep the initialize handshake alive across an
  // agent's calls; all sessions share the one store.
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Agents send no Origin header. Browsers always do.
    if (req.headers.origin || !askedLocally(req)) return refuse(res, 403, "Only programs on this computer can connect.");
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "loupe", mcp: "/mcp" }));
      return;
    }
    if (path !== "/mcp") return refuse(res, 404, "Not found.");

    const sessionId = req.headers["mcp-session-id"]?.toString();
    const known = sessionId ? sessions.get(sessionId) : undefined;
    // 404 tells an agent that its session is gone, for example after a restart, and to start a new one.
    if (sessionId && !known) return refuse(res, 404, "This session has ended. Start a new one.");

    if (req.method === "GET" || req.method === "DELETE") {
      return known ? known.handleRequest(req, res) : refuse(res, 400, "Send initialize first.");
    }
    if (req.method !== "POST") return refuse(res, 405, "Use POST.");

    const raw = await readBody(req);
    if (raw === null) {
      // Hanging up at once would lose the answer on its way out.
      res.once("finish", () => setTimeout(() => req.destroy(), 500).unref());
      return refuse(res, 413, "That message is too big.");
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return refuse(res, 400, "That message is not JSON.");
    }
    if (known) return known.handleRequest(req, res, body);
    if (!isInitializeRequest(body)) return refuse(res, 400, "Send initialize first.");
    const transport = await openSession();
    await transport.handleRequest(req, res, body);
  }

  async function openSession(): Promise<StreamableHTTPServerTransport> {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        const oldest = sessions.size >= MAX_SESSIONS ? [...sessions][0] : undefined;
        if (oldest) {
          sessions.delete(oldest[0]);
          void oldest[1].close();
        }
        sessions.set(id, transport);
      },
    });
    transport.onclose = () => void (transport.sessionId && sessions.delete(transport.sessionId));
    await createServer(store).connect(transport);
    return transport;
  }

  const server = createHttpServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (!res.headersSent) refuse(res, 500, String(e));
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

function refuse(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

// The whole body as text, or null as soon as it is too big.
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.pause();
        resolve(null);
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
