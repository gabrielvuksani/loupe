const ADDRESS = "ws://127.0.0.1:8791/";
const RETRY_MS = 3000;

export type BridgeState = "off" | "connecting" | "connected" | "lost";

export class AnswerError extends Error {
  // The setting the problem is with, when there is one.
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

// The panel's one connection to loupe on this computer. It keeps trying until told to stop.
export function createBridgeClient(on: { onState(state: BridgeState): void; onMessage(message: Record<string, unknown>): void }) {
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let url = "";
  let lastId = 0;
  const waiting = new Map<number, { resolve(answer: Record<string, unknown>): void; reject(e: Error): void }>();

  function open(): void {
    const mine = new WebSocket(url);
    socket = mine;
    // Anything a replaced socket still says is ignored.
    const current = (then: () => void) => () => socket === mine && then();
    mine.addEventListener("open", current(() => on.onState("connected")));
    mine.addEventListener("close", current(() => {
      socket = null;
      failWaiting();
      on.onState("lost");
      retry = setTimeout(open, RETRY_MS);
    }));
    mine.addEventListener("message", (e) => {
      if (socket !== mine) return;
      const message = JSON.parse(String(e.data)) as Record<string, unknown>;
      if (message["type"] !== "answer") return on.onMessage(message);
      const asked = waiting.get(message["id"] as number);
      waiting.delete(message["id"] as number);
      if (message["error"]) asked?.reject(new AnswerError(String(message["error"]), message["field"] as string | undefined));
      else asked?.resolve(message);
    });
  }

  function close(): void {
    clearTimeout(retry);
    const old = socket;
    socket = null;
    old?.close();
    failWaiting();
  }

  function failWaiting(): void {
    for (const { reject } of waiting.values()) reject(new Error("The connection to loupe was lost before it answered. Try again."));
    waiting.clear();
  }

  return {
    connect(token: string): void {
      const wanted = token ? `${ADDRESS}?token=${encodeURIComponent(token)}` : ADDRESS;
      if (socket && url === wanted) return;
      close();
      url = wanted;
      on.onState("connecting");
      open();
    },
    disconnect(): void {
      close();
      on.onState("off");
    },
    ask(message: Record<string, unknown>): Promise<Record<string, unknown>> {
      if (socket?.readyState !== 1) return Promise.reject(new Error("loupe is not running on this computer. Start it with: npx loupe-cli serve"));
      const id = ++lastId;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        socket!.send(JSON.stringify({ ...message, id }));
      });
    },
  };
}
