import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBridgeClient, type BridgeState } from "../entrypoints/lib/bridge-client";

// A stand-in for the browser's WebSocket that the test opens, closes and answers by hand.
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  static live = (): FakeSocket[] => FakeSocket.all.filter((s) => s.readyState < 2);
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text));
  }
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  receive(message: object): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

let states: BridgeState[];
let messages: unknown[];
const client = () => createBridgeClient({ onState: (s) => states.push(s), onMessage: (m) => messages.push(m) });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  FakeSocket.all = [];
  states = [];
  messages = [];
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe("the panel's one connection", () => {
  it("stays one socket however often it is asked to connect, and replaces it when the token changes", () => {
    const c = client();
    c.connect("");
    c.connect("");
    FakeSocket.all[0]!.open();
    c.connect("");
    expect(FakeSocket.all).toHaveLength(1);
    c.connect("tok en");
    expect(FakeSocket.live()).toHaveLength(1);
    expect(FakeSocket.live()[0]!.url).toBe("ws://127.0.0.1:8791/?token=tok%20en");
  });

  it("tries again after it is lost, and an old socket cannot change the state", () => {
    const c = client();
    c.connect("");
    const first = FakeSocket.all[0]!;
    first.open();
    first.close();
    expect(states).toEqual(["connecting", "connected", "lost"]);
    vi.advanceTimersByTime(3000);
    FakeSocket.all[1]!.open();
    first.dispatchEvent(new Event("close"));
    expect(states.at(-1)).toBe("connected");
    expect(FakeSocket.live()).toHaveLength(1);
  });

  it("stops for good when told to", () => {
    const c = client();
    c.connect("");
    FakeSocket.all[0]!.open();
    c.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.live()).toHaveLength(0);
    expect(states.at(-1)).toBe("off");
  });

  it("matches each answer to its question, and fails open questions when the connection is lost", async () => {
    const c = client();
    c.connect("");
    const socket = FakeSocket.all[0]!;
    socket.open();
    const one = c.ask({ type: "stop" });
    const two = c.ask({ type: "send" });
    const three = c.ask({ type: "responsive" });
    socket.receive({ type: "answer", id: socket.sent[1]!["id"], error: "Codex is already working." });
    socket.receive({ type: "answer", id: socket.sent[0]!["id"] });
    socket.receive({ type: "job", phase: "started" });
    await expect(one).resolves.toBeTruthy();
    await expect(two).rejects.toThrow("Codex is already working.");
    socket.close();
    await expect(three).rejects.toThrow(/connection/);
    expect(messages).toEqual([{ type: "job", phase: "started" }]);
  });

  it("says loupe is not running when there is no connection", async () => {
    await expect(client().ask({ type: "send" })).rejects.toThrow(/npx loupe-cli serve/);
  });
});
