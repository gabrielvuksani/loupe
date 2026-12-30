import { WebSocketServer, type WebSocket } from "ws";
import { elementPrompt, EXTENSION_ID, pagePrompt, RequestTooLong, type ElementPacket, type Finding } from "@loupe/engine";
import { assertWebUrl } from "./address-guard";
import { isAgent, projectFolder } from "./agents";
import { createJobs, type Jobs } from "./jobs";
import { askedLocally } from "./local-only";
import { createSelectionStore, type PickPicture, type SelectionStore } from "./selection-store";

const MAX_MESSAGE_BYTES = 16_000_000; // Room for a picture of a large element.

// What the panel can ask for. Every message with an id gets one answer with the same id.
interface Message {
  type?: string;
  id?: unknown;
  packet?: ElementPacket | null;
  picture?: PickPicture;
  page?: { url?: string; score?: number | null; notChecked?: string[]; findings: Finding[] };
  request?: string;
  // This pick was there before. It was not made just now.
  again?: boolean;
  agent?: string;
  folder?: string;
  url?: string;
}

// The panel's connection to this computer. It can start an agent that edits files, so only
// loupe's own extension may connect. Chrome sets the Origin header, and a page cannot fake it.
export function startBridge(port = 8791, store: SelectionStore = createSelectionStore(), token?: string): WebSocketServer & { jobs: Jobs } {
  const wss = new WebSocketServer({
    port,
    host: "127.0.0.1",
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ origin, req }: { origin?: string; req: import("node:http").IncomingMessage }) => {
      if (origin !== `chrome-extension://${EXTENSION_ID}`) {
        if (origin?.startsWith("chrome-extension://")) {
          console.error('loupe · refused an extension that is not this version of loupe. If it is an older loupe, run "npx loupe-cli extension" and reload it in Chrome.');
        }
        return false;
      }
      return askedLocally(req) && (!token || new URL(req.url ?? "/", "http://localhost").searchParams.get("token") === token);
    },
  });
  const send = (ws: WebSocket, message: object): void => ws.send(JSON.stringify(message), () => {});
  const jobs = createJobs((event) => {
    for (const ws of wss.clients) send(ws, { type: "job", ...event });
  });

  // The panel whose pick is shared now. Only that one can change it or take it back.
  let owner: WebSocket | null = null;
  function share(from: WebSocket, packet: ElementPacket | null, request?: string): void {
    owner = packet ? from : null;
    store.set(packet);
    store.setRequest(request?.trim() || null);
  }

  // Returns what to add to the answer. Throws, or returns an error, when it cannot do it.
  async function handle(from: WebSocket, msg: Message): Promise<object> {
    switch (msg.type) {
      case "select":
        // A new pick takes over. One from before, or none at all, never pushes out another panel's.
        if (owner === from || (msg.packet && (!msg.again || !owner))) share(from, msg.packet ?? null, msg.request);
        return {};
      case "request":
        if (owner === from) store.setRequest(msg.request?.trim() || null);
        return {};
      // The person added a picture to that pick, or took it out.
      case "picture":
        if (owner === from) store.setPicture(msg.picture ?? {});
        return {};
      case "send": {
        if (!isAgent(msg.agent)) throw new Error(`loupe does not know an agent called "${msg.agent}".`);
        const project = projectFolder(msg.folder ?? "");
        if ("problem" in project) return { error: project.problem, field: "folder" };
        if (!msg.packet && !msg.page) throw new Error("There is nothing to send. Pick an element or scan the page first.");
        let prompt: string;
        try {
          prompt = msg.packet ? elementPrompt(msg.packet, msg.request) : pagePrompt(msg.page!.findings, msg.request, msg.page);
        } catch (e) {
          if (e instanceof RequestTooLong) return { error: e.message, field: "request" };
          throw e;
        }
        const refused = jobs.start(msg.agent, project.folder, prompt);
        if (refused) throw new Error(refused);
        return {};
      }
      case "stop":
        await jobs.stop(msg.folder ?? "");
        return {};
      case "responsive": {
        const url = msg.url ?? "";
        assertWebUrl(url);
        // Loaded when first needed. It brings in Playwright.
        const { renderProfiles } = await import("./render");
        return { report: await renderProfiles(url) };
      }
      default:
        throw new Error(`loupe does not know the message "${msg.type}".`);
    }
  }

  wss.on("connection", (ws) => {
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      if (owner === ws) share(ws, null);
    });
    send(ws, { type: "jobs", running: jobs.running() });
    ws.on("message", (data) => {
      let msg: Message | null = null;
      try {
        msg = JSON.parse(String(data));
      } catch {
        // Not JSON. There is no id to answer.
      }
      if (typeof msg !== "object" || msg === null) return;
      const { id } = msg;
      handle(ws, msg)
        .then((result) => send(ws, { type: "answer", id, ...result }))
        .catch((e: unknown) => send(ws, { type: "answer", id, error: e instanceof Error ? e.message : String(e) }));
    });
  });
  return Object.assign(wss, { jobs });
}
