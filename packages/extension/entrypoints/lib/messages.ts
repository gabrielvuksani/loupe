import type { Audit, ElementPacket, StyleChange } from "@loupe/engine";

// Each copy of the content script makes up its own id. A reloaded page has a new one, so work
// meant for the page before it is refused instead of landing on the wrong page.
export type PageId = string;

// What a page is doing now. The page tells the panel, never the other way round.
export interface PageState {
  type: "page-state";
  page: PageId;
  inspecting: boolean;
  // Showing the numbers of the tab order.
  numbered: boolean;
  // The kind of color blindness being shown, or "".
  vision: string;
  packet: ElementPacket | null;
  // Goes up with every pick, so the panel can tell a new one from one it has seen.
  picks: number;
  // The score before a preview changed the element.
  before?: number;
}

export interface Preview {
  selector: string;
  ruleId: string;
  changes: StyleChange[];
}
export type PreviewOutcome = "fixed" | "still failing" | "no effect" | "not found";

// From the panel to a page. Every one gets a Reply.
export type ToPage =
  | { type: "sync"; connected: boolean; request: string }
  | { type: "inspect"; on: boolean }
  | { type: "scan" }
  | { type: "locate"; selector: string }
  | ({ type: "preview" } & Preview)
  | { type: "overflow" }
  | { type: "focus-order" }
  | { type: "vision"; cvd: string };

export interface Replies {
  sync: PageState;
  inspect: PageState;
  scan: Audit & { url: string };
  locate: { found: boolean };
  preview: { outcome: PreviewOutcome };
  overflow: { count: number };
  "focus-order": PageState;
  vision: PageState;
}

// From a page to the background.
export type ToBackground =
  | { type: "load-checks" }
  | { type: "picture"; rect: { left: number; top: number; width: number; height: number }; dpr: number };

export type Reply<T> = { ok: T } | { error: string };

// Answer a message once the work is done, whether it worked or not.
export function replyWith(work: Promise<unknown>, reply: (r: Reply<unknown>) => void): true {
  work.then(
    (ok) => reply({ ok: ok ?? {} }),
    (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }),
  );
  return true; // keeps the channel open
}
