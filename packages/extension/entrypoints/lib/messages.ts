import type { Audit, ElementPacket, StyleChange } from "@loupe/engine";
import type { PreviewOutcome } from "./preview";

// Each copy of the content script makes up its own id, so a reloaded page has a new one.
export type PageId = string;
// One check of a page or an element. The page keeps the elements it found, so Locate and Preview act
// on those, and an id from another page or an older check is refused.
export type CheckId = `${PageId}-${number}`;
export const pageOf = (check: CheckId): PageId => check.slice(0, check.lastIndexOf("-"));

export interface PagePick {
  // Names this one pick. A preview checks it again, and that is still the same pick.
  pick: string;
  check: CheckId;
  packet: ElementPacket;
  // The score before a preview changed the element, and what came of that preview.
  before?: number;
  outcome?: PreviewOutcome;
}

// What a page is doing now. The page tells the panel, never the other way round.
export interface PageState {
  type: "page-state";
  page: PageId;
  url: string;
  inspecting: boolean;
  // Showing the numbers of the tab order.
  numbered: boolean;
  // The kind of color blindness being shown, or "".
  vision: string;
  pick: PagePick | null;
  // The person picked it just now. Otherwise it was there before.
  justPicked?: true;
}

export interface Preview {
  check: CheckId;
  selector: string;
  ruleId: string;
  changes: StyleChange[];
}

// From the panel to a page. Every one gets a Reply.
export type ToPage =
  | { type: "sync"; connected: boolean; request: string }
  | { type: "inspect"; on: boolean }
  | { type: "scan" }
  // Without a check it is something loupe's own browser found, and only the selector is known.
  | { type: "locate"; check?: CheckId; selector: string }
  | ({ type: "preview" } & Preview)
  | { type: "overflow" }
  | { type: "focus-order" }
  | { type: "vision"; cvd: string };

export interface Replies {
  sync: PageState;
  inspect: PageState;
  // `url` is where the page really is, and stays in the panel. `address` is the same without what somebody
  // typed, to share.
  scan: { audit: Audit; url: string; address: string; check: CheckId };
  // Hidden: it is on the page, and not to be seen at this window size.
  locate: { found: "shown" | "hidden" | "gone" };
  preview: { outcome: PreviewOutcome };
  // Whether the page scrolls sideways, and how many elements were found that make it.
  overflow: { scrolls: boolean; count: number };
  // `frames` when there is a frame among the stops. What is inside one cannot be seen from the page.
  // `unsure` says why the order can be another one.
  "focus-order": PageState & { frames: boolean; unsure: string[] };
  vision: PageState;
}

// From a page to the background.
export type ToBackground =
  | { type: "load-checks" }
  | { type: "picture"; rect: { left: number; top: number; width: number; height: number }; dpr: number }
  // What to hide for a picture that is being taken now. Asked in every frame.
  | { type: "cover" }
  // Nobody waits for the pictures of this page any more. What was hidden for one shows again.
  | { type: "no-picture" };

export interface Picture {
  // Null when there is none to be had.
  image: string | null;
  // It has gray boxes where a field is filled in, and empty spaces where the page shows a copy of that.
  fieldsLeftOut: boolean;
}

export type Reply<T> = { ok: T } | { error: string };

// Answer a message once the work is done, whether it worked or not.
export function replyWith(work: Promise<unknown>, reply: (r: Reply<unknown>) => void): true {
  work.then(
    (ok) => reply({ ok: ok ?? {} }),
    (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }),
  );
  return true; // keeps the channel open
}
