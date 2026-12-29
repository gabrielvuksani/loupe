import { elementPrompt, type ElementPacket } from "@loupe/engine";
import type { InPage } from "@loupe/engine/in-page";
import { simulate } from "./lib/color-vision";
import { focusOrder } from "./lib/focus-order";
import { replyWith, type PageState, type Preview, type PreviewOutcome, type Replies, type Reply, type ToBackground, type ToPage } from "./lib/messages";
import { createOverlay } from "./lib/overlay";
import { popoverHtml, type PopoverState } from "./lib/popover-view";

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled], [type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]";
const NOTICE_MS = 1600;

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
    let picked: { el: Element; packet: ElementPacket | null; before?: number } | null = null;
    // Counts picks, so a slow answer about an earlier one is dropped.
    let turn = 0;
    let picks = 0;
    let returnFocus: HTMLElement | null = null;
    let previewing = false;
    let connected = false;
    let request = "";
    let numbered = false;
    let vision = "";

    const state = (): PageState => ({ type: "page-state", page, inspecting, numbered, vision, picks, packet: picked?.packet ?? null, ...(picked?.before === undefined ? {} : { before: picked.before }) });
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
      if (key === "ArrowDown") return visible(el.children)[0];
      const row = visible(el.parentElement?.children ?? []);
      if (key === "ArrowLeft") return row[row.indexOf(el) - 1];
      if (key === "ArrowRight") return row[row.indexOf(el) + 1];
      return undefined;
    }
    const visible = (els: Iterable<Element>): Element[] => [...els].filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 0);
    const nameOf = (el: Element): string => `${el.localName} ${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 60)}`;

    async function pick(el: Element, before?: number): Promise<void> {
      const mine = ++turn;
      if (!overlay.isPopoverOpen()) returnFocus = document.activeElement as HTMLElement | null;
      const name = shared.__loupe?.describe(el).label ?? el.localName;
      try {
        if (before === undefined) overlay.closePopover();
        const { left, top, width, height } = el.getBoundingClientRect();
        // Before the popover opens, so it is never in the picture.
        const { image } = await background<{ image: string | null }>({ type: "picture", rect: { left, top, width, height }, dpr: window.devicePixelRatio }).catch(() => ({ image: null }));
        if (mine !== turn) return;
        picked = { el, packet: null, ...(before === undefined ? {} : { before }) };
        if (before === undefined) draw({ checking: name });
        const packet = await (await checks()).inspect(el);
        if (mine !== turn) return;
        picks++;
        picked.packet = { ...packet, ...(image ? { screenshot: image } : {}) };
        draw({ packet: picked.packet, ...(before === undefined ? {} : { before }) });
        // Taking the picture hid the popover for a moment, and focus with it.
        if (before !== undefined) overlay.focusPopover();
      } catch (e) {
        if (mine === turn) draw({ checking: name, problem: `This could not be checked. ${e instanceof Error ? e.message : ""}` });
      }
      tellPanel();
    }

    function draw(popover: PopoverState): void {
      if (picked) overlay.openPopover(picked.el, picked.packet?.label ?? "checking", popoverHtml(popover, connected));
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
      const fixes = packet.findings.filter((f) => f.category === "a11y" && f.fix);
      (await checks()).apply(fixes.flatMap((f) => f.fix!.changes.map((c) => ({ selector: f.selector, property: c.property, to: c.to }))));
      if (picked) await pick(picked.el, packet.score ?? undefined);
    }

    // ---------- what the panel asks for ----------
    async function preview({ selector, ruleId, changes }: Preview): Promise<{ outcome: PreviewOutcome }> {
      const loupe = await checks();
      const el = loupe.find(selector);
      if (!el) return { outcome: "not found" };
      const results = loupe.apply(changes.map((c) => ({ selector, property: c.property, to: c.to })));
      if (results.every((r) => r.result === "no effect")) return { outcome: "no effect" };
      const { findings } = await loupe.inspect(el);
      const before = picked?.packet?.score;
      if (picked && picked.el.contains(el)) await pick(picked.el, before ?? undefined);
      return { outcome: findings.some((f) => f.ruleId === ruleId && f.selector === selector) ? "still failing" : "fixed" };
    }

    async function locate(selector: string): Promise<{ found: boolean }> {
      const el = (await checks()).find(selector);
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
        return { ...(await (await checks()).audit()), url: location.href };
      } finally {
        overlay.scanning(false);
      }
    }

    function toggleFocusOrder(): void {
      numbered = !numbered;
      const stops = numbered ? visible(document.querySelectorAll(FOCUSABLE)).map((el, dom) => ({ el, dom, tabindex: Number.parseInt(el.getAttribute("tabindex") ?? "0", 10) || 0 })) : [];
      overlay.numbers(focusOrder(stops).map(({ el, tabindex }) => ({ el, manual: tabindex > 0 })));
    }

    async function answer(message: ToPage): Promise<unknown> {
      switch (message.type) {
        case "sync":
          ({ connected, request } = message);
          if (picked?.packet && overlay.isPopoverOpen()) draw({ packet: picked.packet, ...(picked.before === undefined ? {} : { before: picked.before }) });
          return state();
        case "inspect":
          setInspecting(message.on);
          return state();
        case "scan":
          return scan();
        case "locate":
          return locate(message.selector);
        case "preview":
          return preview(message);
        case "overflow": {
          const els = (await checks()).overflowing();
          overlay.mark(els, 6000);
          return { count: els.length };
        }
        case "focus-order":
          toggleFocusOrder();
          return state();
        case "vision":
          vision = message.cvd;
          simulate(vision);
          return state();
      }
    }

    browser.runtime.onMessage.addListener((message: (ToPage & { page?: string }) | { type: "toggle-inspect" }, _sender, reply) => {
      if (message.type === "toggle-inspect") {
        setInspecting(!inspecting);
        tellPanel();
        return undefined;
      }
      if (message.page && message.page !== page) {
        reply({ error: "This page has changed since loupe checked it. Scan it again." } satisfies Reply<never>);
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
