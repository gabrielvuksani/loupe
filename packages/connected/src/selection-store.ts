import type { ElementPacket } from "@loupe/engine";

export interface TasteScore {
  score: number;
  notes: string;
}

// What is picked in the browser panel, what the user wants done with it, and the agent's own
// rating of it. The panel's connection writes it and the agents' endpoint reads it.
export interface SelectionStore {
  get(): ElementPacket | null;
  set(packet: ElementPacket | null): void;
  getTaste(): TasteScore | null;
  setTaste(taste: TasteScore | null): void;
  getRequest(): string | null;
  setRequest(request: string | null): void;
}

export function createSelectionStore(): SelectionStore {
  let current: ElementPacket | null = null;
  let taste: TasteScore | null = null;
  let request: string | null = null;
  return {
    get: () => current,
    set: (packet) => {
      current = packet;
      taste = null; // it was about the last selection
      request = null; // so was the request
    },
    getTaste: () => taste,
    setTaste: (t) => {
      taste = t;
    },
    getRequest: () => request,
    setRequest: (r) => {
      request = r;
    },
  };
}
