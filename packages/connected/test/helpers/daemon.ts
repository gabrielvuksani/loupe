import type { AddressInfo, Server } from "node:net";
import { once } from "node:events";
import WebSocket, { type WebSocketServer } from "ws";
import { EXTENSION_ID, type ElementPacket } from "@loupe/engine";

export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

export async function portOf(server: WebSocketServer | Server): Promise<number> {
  if (!server.address()) await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

export type Reply = Record<string, unknown> & { type: string };

// A panel, as the bridge sees it.
export class Panel {
  readonly got: Reply[] = [];
  private constructor(readonly socket: WebSocket) {
    socket.on("message", (d) => this.got.push(JSON.parse(String(d))));
  }
  static async open(port: number, path = "", options: WebSocket.ClientOptions = { origin: EXTENSION_ORIGIN }): Promise<Panel | null> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/${path}`, options);
    const panel = new Panel(socket);
    return new Promise((done) => {
      socket.once("open", () => done(panel)).once("error", () => done(null));
    });
  }
  async next(match: (m: Reply) => boolean): Promise<Reply> {
    for (let i = 0; i < 500; i++) {
      const found = this.got.find(match);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no such reply. Got: ${JSON.stringify(this.got).slice(0, 500)}`);
  }
  ask(message: Record<string, unknown> & { id: number }): Promise<Reply> {
    this.socket.send(JSON.stringify(message));
    return this.next((m) => m["type"] === "answer" && m["id"] === message.id);
  }
}

export const packet: ElementPacket = {
  selector: "main > button",
  label: "button.ghost",
  tag: "button",
  text: "Watch the tour",
  styles: { color: "rgb(174, 182, 194)" },
  findings: [{ ruleId: "contrast", title: "Low text contrast", category: "a11y", severity: "high", selector: "main > button", message: "Text contrast is 1.9:1." }],
  score: 88,
  checked: 1,
  notChecked: [],
};
