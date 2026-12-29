import { childrenOf, elementPrompt, parentOf, seenElement, type ElementPacket, type Seen } from "@loupe/engine";
import type { AppliedChange, InPage } from "@loupe/engine/in-page";
import { addressOf } from "./lib/address";
import { simulate } from "./lib/color-vision";
import { replyWith, type CheckId, type PageState, type Preview, type Replies, type Reply, type ToBackground, type ToPage } from "./lib/messages";
import { createOverlay } from "./lib/overlay";
import { popoverHtml, type PopoverState } from "./lib/popover-view";
import { matches, PREVIEW_SAYS, previewOutcome, type Tried } from "./lib/preview";

const NOTICE_MS = 1600;
// Chrome takes two pictures a second and refuses the next.
const PICTURE_PAUSE_MS = 1100;

// One check, the address it was made at, and the elements it found.
interface Check {
  id: CheckId;
  address: string;
  seen: Seen;
}
interface Picked {
  el: Element;
  check: Check;
  packet: ElementPacket | null;
  // After a preview: the score before it, and what came of it.
  before?: number;
  said?: string;
}
// Fixes that were just tried on the picked element.
interface Attempt {
  before: number | undefined;
  applied: Array<AppliedChange["result"]>;
  tried: Tried[];
}

// Runs in every page: picking an element, the popover, and whatever the panel asks for.
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",
  main() {
    const shared = globalThis as { __loupeLoaded?: boolean; __loupe?: InPage };
    // The panel also loads this script into tabs that were open before loupe was.
    if (shared.__loupeLoaded) return;
    shared.__loupeLoaded = true;

    const page = crypto.getRandomValues(new Uint32Array(2)).join("-");
    const overlay = createOverlay(onPopoverAction);
    let inspecting = false;
    let hovered: Element | null = null;
    let picked: Picked | null = null;
    let scanned: Check | null = null;
    let checksMade = 0;
    // Counts picks, so a slow answer about an earlier one is dropped.
    let turn = 0;
    let returnFocus: HTMLElement | null = null;
    let previewing = false;
    let connected = false;
    let request = "";
    let numbered = false;
    let vision = "";

    const newCheck = (): Check => ({ id: `${page}-${++checksMade}`, address: addressOf(location.href), seen: new Map() });
    // An app can move to another address and leave this script running.
    const isHere = (check: Check): boolean => check.address === addressOf(location.href);
    function checkFor(id: CheckId): Check {
      const check = [scanned, picked?.check].find((c) => c?.id === id);
      if (!check || !isHere(check)) throw new Error("This page has changed since loupe checked it. Check it again.");
      return check;
    }

    function state(): PageState {
      const pick = picked?.packet && isHere(picked.check) ? { check: picked.check.id, packet: picked.packet, ...(picked.before === undefined ? {} : { before: picked.before }) } : null;
      return { type: "page-state", page, url: location.href, inspecting, numbered, vision, pick };
    }
    const tellPanel = (): void => void browser.runtime.sendMessage(state()).catch(() => {}); // no panel is open

    async function background<T>(message: ToBackground): Promise<T> {
      const reply = (await browser.runtime.sendMessage(message)) as Reply<T>;
      if ("error" in reply) throw new Error(reply.error);
      return reply.ok;
    }

    async function checks(): Promise<InPage> {
      if (!shared.__loupe) await background({ type: "load-checks" });
      if (!shared.__loupe) throw new Error("loupe could not load its checks into this page. Reload the page and try again.");
      return shared.__loupe;
    }

    // ---------- picking an element ----------
    function setInspecting(on: boolean): void {
      if (on === inspecting) return;
      inspecting = on;
      const wire = on ? document.addEventListener : document.removeEventListener;
      wire.call(document, "mousemove", onMove as EventListener, true);
      wire.call(document, "click", onClick as EventListener, true);
      wire.call(document, "keydown", onKey as EventListener, true);
      wire.call(document, "focusin", onFocus as EventListener, true);
      if (on) void checks().catch(() => {}); // ready by the first click
      else {
        hover(null);
        closePopover();
      }
    }

    function hover(el: Element | null, name = ""): void {
      hovered = el;
      overlay.highlight(el, name);
    }

    // The element under an event, also inside open shadow roots. Null for loupe's own.
    function under(e: Event): Element | null {
      const el = e.composedPath()[0];
      return overlay.owns(e.target) || !(el instanceof Element) ? null : el;
    }

    function onMove(e: MouseEvent): void {
      const el = under(e);
      if (!el || !e.isTrusted) return;
      hover(el);
      // Hold Shift to measure from the picked element to this one.
      if (picked && e.shiftKey && el !== picked.el) overlay.measure(picked.el, el);
      else overlay.measure(null);
    }

    // A page can make up a click. Only a real one picks something.
    function onClick(e: MouseEvent): void {
      const el = under(e);
      if (!el || !e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      void pick(el);
    }

    function onFocus(e: FocusEvent): void {
      const el = under(e);
      if (el && e.isTrusted) hover(el, nameOf(el));
    }

    function onKey(e: KeyboardEvent): void {
      if (!e.isTrusted) return;
      if (previewing) {
        // The popover is out of sight for its picture, so a held key would land on the page.
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (overlay.isPopoverOpen()) return closePopover();
        setInspecting(false);
        return tellPanel();
      }
      // Buttons in the popover handle their own keys.
      if (overlay.owns(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
      const from = hovered ?? (document.activeElement !== document.body ? document.activeElement : null);
      const to = from ? step(from, e.key) : e.key.startsWith("Arrow") ? visible(document.body.children)[0] : undefined;
      if (to) {
        to.scrollIntoView({ block: "nearest", inline: "nearest" });
        hover(to, nameOf(to));
      } else if (e.key === "Enter" && from) void pick(from);
      else if (!e.key.startsWith("Arrow")) return;
      e.preventDefault();
      e.stopPropagation();
    }

    // Move through the page's structure: up to the parent, down into the first child, or sideways.
    function step(el: Element, key: string): Element | undefined {
      if (key === "ArrowUp") return el === document.body ? undefined : (el.parentElement ?? undefined);
      if (key === "ArrowDown") return visible(childrenOf(el))[0];
      const row = visible(el.parentElement ? childrenOf(el.parentElement) : []);
      if (key === "ArrowLeft") return row[row.indexOf(el) - 1];
      if (key === "ArrowRight") return row[row.indexOf(el) + 1];
      return undefined;
    }
    const visible = (els: Iterable<Element>): Element[] => [...els].filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 0);
    const nameOf = (el: Element): string => `${el.localName} ${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 60)}`;

    async function pick(el: Element, attempt?: Attempt): Promise<void> {
      const mine = ++turn;
      if (!overlay.isPopoverOpen()) returnFocus = document.activeElement as HTMLElement | null;
      const name = shared.__loupe?.describe(el).label ?? el.localName;
      try {
        if (!attempt) {
          overlay.closePopover();
          request = ""; // it was about the element before
        }
        // Before the popover opens, so it does not come and go.
        const image = await pictureOf(el, () => mine === turn);
        if (mine !== turn) return;
        const check = newCheck();
        if (!attempt) {
          picked = { el, check, packet: null };
          draw({ checking: name });
        }
        const packet = await (await checks()).inspect(el, check.seen);
        if (mine !== turn) return;
        const outcome = attempt?.applied.length ? previewOutcome(attempt.applied, packet, matches(attempt.tried, check.seen)) : undefined;
        picked = { el, check, packet: { ...packet, ...(image ? { screenshot: image } : {}) }, ...(attempt?.before === undefined ? {} : { before: attempt.before }), ...(outcome ? { said: PREVIEW_SAYS[outcome] } : {}) };
        drawPacket();
        if (picked.said) overlay.announce(picked.said);
      } catch (e) {
        if (mine === turn) draw({ checking: name, problem: `This could not be checked. ${e instanceof Error ? e.message : ""}` });
      }
      tellPanel();
    }

    // Null when there is none to be had. A pick goes on without it.
    async function pictureOf(el: Element, wanted: () => boolean, again = true): Promise<string | null> {
      const { left, top, width, height } = el.getBoundingClientRect();
      overlay.unseen(true);
      try {
        return (await background<{ image: string | null }>({ type: "picture", rect: { left, top, width, height }, dpr: window.devicePixelRatio })).image;
      } catch (e) {
        // Chrome can end the background halfway, and then the page is still covered.
        await background({ type: "uncover" }).catch(() => {});
        if (!again || !/MAX_CAPTURE_VISIBLE_TAB/.test(String(e))) return null;
      } finally {
        overlay.unseen(false);
      }
      await new Promise((r) => setTimeout(r, PICTURE_PAUSE_MS));
      return wanted() ? pictureOf(el, wanted, false) : null;
    }

    function draw(popover: PopoverState): void {
      if (picked) overlay.openPopover(picked.el, picked.packet?.label ?? "checking", popoverHtml(popover, connected));
    }
    function drawPacket(): void {
      if (picked?.packet) draw({ ...picked, packet: picked.packet });
    }

    function closePopover(): void {
      turn++;
      const wasOpen = overlay.isPopoverOpen();
      overlay.closePopover();
      overlay.measure(null);
      if (wasOpen) returnFocus?.focus({ preventScroll: true });
      if (picked && !picked.packet) picked = null;
    }

    // ---------- the popover's buttons ----------
    function onPopoverAction(action: string, button: HTMLElement): void {
      if (action === "close") return closePopover();
      const packet = picked?.packet;
      if (!packet) return;
      if (action === "copy") void copy(elementPrompt(packet, request)).then((ok) => flash(button, ok ? "Copied" : "Could not copy"));
      // Holding Enter presses a button over and over.
      if (action !== "preview" || previewing) return;
      previewing = true;
      void previewAll(packet)
        .catch(() => flash(button, "Could not preview"))
        .finally(() => (previewing = false));
    }

    async function copy(text: string): Promise<boolean> {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return overlay.copyWithSelection(text); // no clipboard on plain http pages
      }
    }

    function flash(button: HTMLElement, text: string): void {
      const label = button.textContent;
      button.textContent = text;
      overlay.announce(text);
      window.setTimeout(() => (button.textContent = label), NOTICE_MS);
    }

    // Try every fix for the picked element, then run the same check on it again.
    async function previewAll(packet: ElementPacket): Promise<void> {
      if (!picked) return;
      const { seen } = checkFor(picked.check.id);
      const fixes = packet.findings.filter((f) => f.category === "a11y" && f.fix).map((f) => ({ ...f, changes: f.fix!.changes }));
      await pick(picked.el, { before: packet.score ?? undefined, ...(await tryFixes(fixes, seen)) });
    }

    async function tryFixes(fixes: ReadonlyArray<Omit<Preview, "check">>, seen: Seen): Promise<Pick<Attempt, "applied" | "tried">> {
      const tried = fixes.map((f) => ({ ruleId: f.ruleId, el: seenElement(seen, f.selector) }));
      const changes = fixes.flatMap((f) => f.changes.map((c) => ({ selector: f.selector, property: c.property, to: c.to })));
      return { tried, applied: (await checks()).apply(changes, seen).map((r) => r.result) };
    }

    // ---------- what the panel asks for ----------
    async function preview(fix: Preview): Promise<Replies["preview"]> {
      const { seen } = checkFor(fix.check);
      const el = seenElement(seen, fix.selector);
      if (!el) return { outcome: "not found" };
      const { applied, tried } = await tryFixes([fix], seen);
      const after: Seen = new Map();
      const outcome = previewOutcome(applied, await (await checks()).inspect(el, after), matches(tried, after));
      if (picked?.packet && isInside(el, picked.el)) await pick(picked.el, { before: picked.packet.score ?? undefined, applied: [], tried: [] });
      return { outcome };
    }

    function isInside(el: Element, outer: Element): boolean {
      for (let n: Element | null = el; n; n = parentOf(n)) if (n === outer) return true;
      return false;
    }

    async function locate(selector: string, check?: CheckId): Promise<Replies["locate"]> {
      const el = check === undefined ? (await checks()).find(selector) : seenElement(checkFor(check).seen, selector);
      if (!el) return { found: false };
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      await new Promise((r) => setTimeout(r, calm ? 50 : 400));
      overlay.mark([el], NOTICE_MS);
      return { found: true };
    }

    async function scan(): Promise<Replies["scan"]> {
      overlay.scanning(true);
      try {
        const check = newCheck();
        const url = location.href;
        const audit = await (await checks()).audit(undefined, check.seen);
        scanned = check;
        return { audit, url, check: check.id };
      } finally {
        overlay.scanning(false);
      }
    }

    async function toggleFocusOrder(): Promise<void> {
      overlay.numbers(numbered ? [] : (await checks()).tabStops());
      numbered = !numbered;
    }

    async function answer(message: ToPage): Promise<unknown> {
      switch (message.type) {
        case "sync":
          ({ connected, request } = message);
          if (overlay.isPopoverOpen()) drawPacket();
          return state();
        case "inspect":
          setInspecting(message.on);
          return state();
        case "scan":
          return scan();
        case "locate":
          return locate(message.selector, message.check);
        case "preview":
          return preview(message);
        case "overflow": {
          const els = (await checks()).overflowing();
          overlay.mark(els, 6000);
          return { count: els.length };
        }
        case "focus-order":
          await toggleFocusOrder();
          return state();
        case "vision":
          vision = message.cvd;
          simulate(vision);
          return state();
      }
    }

    browser.runtime.onMessage.addListener((message: ToPage | { type: "toggle-inspect" }, _sender, reply) => {
      if (message.type === "toggle-inspect") {
        setInspecting(!inspecting);
        tellPanel();
        return undefined;
      }
      return replyWith(answer(message), reply);
    });

    // The panel holds a line open. When it closes, stop picking, so the page is never left stuck.
    browser.runtime.onConnect.addListener((port) => {
      if (port.name === "loupe-panel") port.onDisconnect.addListener(() => setInspecting(false));
    });

    tellPanel();
  },
});
