import { activeElement, anyShadowRoot, closestAround, isInside, isUsable, openModal, OVERLAY_TAG, own } from "@loupe/engine";
import { betweenGaps } from "./measure";
import { placePopover } from "./position";
import { renderInto } from "./html";

const GOLD = "#e8b54a";
const MINT = "#5fd0a8";
const RED = "#ff6b6b";

// Everything loupe draws on a page, in one element with a closed shadow root. The page cannot
// look inside it or press its buttons from a script. It can sit inside a dialog of the page, whose
// rules for everything in there would win from these without the !important. It has no size, because
// axe does not judge the contrast of text with something over it. What is drawn hangs out of it.
const CSS = `
  :host { all: initial !important; display: block !important; position: fixed !important; left: 0 !important; top: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important; }
  * { box-sizing: border-box; }
  .layer { position: fixed; inset: 0; }
  .unseen { opacity: 0; }
  .vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .target { position: absolute; border: 2px solid ${GOLD}; border-radius: 6px; box-shadow: 0 0 0 1px rgba(20,23,31,.6); background: rgba(232,181,74,.07); }
  .size { position: absolute; left: -2px; top: -19px; font: 600 11px/1 ui-monospace, monospace; color: #1a1407; background: ${GOLD}; padding: 2px 5px; border-radius: 4px; white-space: nowrap; }
  .size.inside { top: 2px; }
  .mark { position: absolute; border: 2px solid ${RED}; background: rgba(255,107,107,.07); }
  .other { position: absolute; border: 1px dashed ${MINT}; }
  .gap { position: absolute; border: 0 dashed ${MINT}; }
  .gap span { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); font: 600 10px/1 ui-monospace, monospace; color: #06281f; background: ${MINT}; padding: 1px 4px; border-radius: 3px; }
  .order { position: absolute; transform: translate(-50%,-50%); font: 700 11px/16px ui-monospace, monospace; color: #1a1407; background: ${GOLD}; min-width: 18px; text-align: center; padding: 1px 4px; border-radius: 9px; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
  .order.manual { background: ${RED}; }
  .scan { position: absolute; left: 0; right: 0; height: 3px; background: linear-gradient(90deg, transparent, ${GOLD}, transparent); animation: scan .85s cubic-bezier(.4,0,.2,1) infinite; }
  @keyframes scan { from { transform: translateY(-6px); } to { transform: translateY(100vh); } }
  @media (prefers-reduced-motion: reduce) { .scan { display: none; } }

  .popover { position: absolute; pointer-events: auto; width: min(300px, calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow: auto; overscroll-behavior: contain;
    font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; color: #f3f5f8; background: #161922; border: 1px solid rgba(232,181,74,.28); border-radius: 12px; padding: 12px 13px; box-shadow: 0 12px 30px rgba(0,0,0,.45); overflow-wrap: anywhere; }
  .popover:focus { outline: none; }
  :focus-visible { outline: 2px solid #f6cf6e; outline-offset: 2px; }
  .popover p, .popover h2, .popover ul { margin: 0; padding: 0; list-style: none; }
  .head { display: flex; align-items: center; gap: 7px; }
  .tag { font-weight: 700; font-size: 13px; color: #f6cf6e; }
  .role { font-size: 11px; color: #aab2c0; }
  .score { margin-left: auto; font-size: 11px; font-weight: 600; color: #aab2c0; white-space: nowrap; background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.16); padding: 2px 8px; border-radius: 999px; }
  .score.better { color: ${MINT}; border-color: rgba(95,208,168,.4); }
  .x { font: inherit; font-size: 18px; line-height: 1; min-width: 28px; height: 28px; margin: -4px -6px -4px 0; border: 0; border-radius: 7px; background: none; color: #c4ccd8; cursor: pointer; }
  .head .tag + .x { margin-left: auto; }
  .x:hover { background: rgba(255,255,255,.08); }
  .meta, .hint, .where { font-size: 11.5px; color: #aab2c0; }
  .popover .meta, .popover .text, .popover .hint { margin-top: 7px; }
  .text { color: #c4ccd8; font-size: 12px; }
  .shot { display: block; width: 100%; max-height: 140px; object-fit: contain; margin-top: 9px; border-radius: 8px; border: 1px solid rgba(255,255,255,.1); background: rgba(0,0,0,.25); }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 11px; }
  .act { font: 600 12px/1.3 ui-sans-serif, system-ui, sans-serif; cursor: pointer; min-height: 34px; padding: 8px 12px; flex: 1 1 auto; border-radius: 9px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.05); color: #d5dbe5; }
  .act:hover { border-color: rgba(232,181,74,.45); color: #fff; }
  .gold, .gold:hover { background: ${GOLD}; color: #1a1407; border-color: ${GOLD}; }
  .gold:hover { background: #f6cf6e; }
  .caution { margin-top: 10px; padding: 8px 10px; border-radius: 9px; background: rgba(255,180,84,.12); font-size: 11.5px; color: #d5dbe5; }
  .caution h4 { margin: 0; font-size: 11.5px; color: #f3f5f8; }
  .caution li { margin-top: 2px; }
  details { margin-top: 11px; border-top: 1px solid rgba(255,255,255,.1); padding-top: 9px; }
  summary { cursor: pointer; font-size: 12px; color: #c4ccd8; min-height: 24px; }
  .findings li { margin-top: 8px; background: rgba(255,255,255,.03); border: 1px solid rgba(255,255,255,.1); border-radius: 9px; padding: 8px 10px; font-size: 12px; color: #c4ccd8; }
  .findings b { color: #f3f5f8; }
  .findings .fix li { margin: 4px 0 0; padding: 0; border: 0; background: none; font: 11px/1.4 ui-monospace, monospace; color: ${MINT}; }
  .sev { font-size: 10.5px; font-weight: 700; border: 1px solid; border-radius: 5px; padding: 0 5px; }
  .high { color: #ff8f8f; } .medium { color: #ffb454; } .low, .note { color: #aab2c0; }`;

const LAYER = 'dialog:modal, :popover-open, [role="dialog"], [role="alertdialog"]';
const MARGIN = 8;
// How often loupe asks whether it is still where it belongs. It only asks while it shows something.
const LOOK_MS = 250;
const px = (n: number): string => `${n}px`;

// `onBlocked` hears again and again whether the page lets no press through to the popover.
export function createOverlay(onAction: (action: string, button: HTMLElement) => void, onBlocked: (on: boolean) => void) {
  const host = document.createElement(OVERLAY_TAG);
  // Puts it in the browser's top layer, next to open dialogs and menus. Opening it closes nothing.
  host.popover = "manual";
  // Many sites leave hidden elements out of the space and the lines they put between things. The
  // style above shows it anyway.
  host.hidden = true;
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const layer = (): HTMLElement => {
    const el = document.createElement("div");
    el.className = "layer";
    return el;
  };
  const [marks, order, measure, target, scan] = [layer(), layer(), layer(), layer(), layer()];
  const spoken = Object.assign(document.createElement("div"), { className: "vh" });
  spoken.setAttribute("role", "status");
  const popover = document.createElement("div");
  popover.className = "popover";
  popover.tabIndex = -1;
  popover.setAttribute("role", "dialog");
  popover.hidden = true;
  const all = layer();
  all.append(marks, order, measure, target, scan, popover);
  root.append(style, all, spoken);

  let numbered: ReadonlyArray<{ el: Element; manual: boolean }> = [];
  let frame = 0;
  // Numbers stay on their elements while the page moves under them.
  const follow = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(placeNumbers);
  };
  function placeNumbers(): void {
    numbered.forEach(({ el }, i) => {
      const badge = order.children[i] as HTMLElement;
      const { left, top } = own(el).getBoundingClientRect();
      badge.hidden = !own(el).checkVisibility();
      Object.assign(badge.style, { left: px(left), top: px(top) });
    });
  }

  let anchor: Element | null = null;
  let marksTimer = 0;
  let pictures = 0;

  // A script on the page can make up clicks and key presses. Only real ones count.
  popover.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-do]");
    if (e.isTrusted && button) onAction(button.dataset["do"]!, button);
  });
  // The page's own shortcuts should not react to what happens in here.
  // Some also pull focus back into a dialog of theirs as soon as something else has it.
  for (const type of ["click", "keydown", "keyup", "keypress", "pointerdown", "mousedown", "focusin", "focusout"]) popover.addEventListener(type, (e) => e.stopPropagation());
  new ResizeObserver(place).observe(popover);

  // ---------- where loupe draws ----------
  let picking = false;
  // What it is showing something about.
  let subject: Element | null = null;
  const inUse = (): boolean => picking || !popover.hidden || [marks, order, measure, target, scan].some((l) => l.hasChildNodes());

  // An open dialog covers everything outside it and switches it off, or takes keyboard focus back from
  // it. An open menu closes when something outside it is pressed. So loupe draws inside the dialog on
  // top, and inside the menu or dialog there that holds what this is about.
  // Never inside one that shows nothing put into it, like a frame.
  const unfit = new WeakSet<Element>();
  function homeFor(about: Element | null): Element {
    const isOpen = (el: Element): boolean => el !== host && own(el).matches(LAYER) && isUsable(el) && !unfit.has(el);
    const layerOf = (el: Element | null): Element | null => (el ? closestAround(el, isOpen) : null);
    const top = openModal() ?? layerOf(activeElement());
    const near = layerOf(about);
    return near && (!top || isInside(near, top)) ? near : (top ?? document.documentElement);
  }

  // The one place that puts loupe into the page, moves it, and takes it out. It is only there while
  // there is something to show. A page can see it, and React draws a whole page again, without what a
  // person typed, when it finds an element it does not know.
  let covered = false;
  let blocker: Element | null = null;
  let watch = 0;
  function settle(): void {
    if (!inUse()) {
      clearInterval(watch);
      watch = 0;
      blocker = null;
      onBlocked(false);
      return host.remove();
    }
    watch ||= window.setInterval(look, LOOK_MS);
    const focused = root.activeElement as HTMLElement | null;
    for (;;) {
      const home = homeFor(popover.hidden ? subject : anchor);
      const into = anyShadowRoot(home) ?? home;
      if (host.parentNode === into && !covered) return;
      // Not as the last child, which sites often give other space than the rest.
      if (host.parentNode !== into) own(into).insertBefore(host, home === document.documentElement ? null : own(into).lastElementChild);
      else if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
      covered = false;
      if (home === document.documentElement || host.checkVisibility()) break;
      unfit.add(home);
    }
    focused?.focus({ preventScroll: true });
  }

  const reachedAt = (x: number, y: number): Element | null => (host.isConnected ? (host.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y) : null);
  // What a press on the popover would reach instead of it, or null.
  function inTheWay(): Element | null {
    if (popover.hidden) return null;
    const { left, top, right, bottom } = popover.getBoundingClientRect();
    const [x, y, inside] = [(left + right) / 2, (top + bottom) / 2, 12];
    for (const [px, py] of [[x, y], [left + inside, top + inside], [right - inside, top + inside], [left + inside, bottom - inside], [right - inside, bottom - inside]] as const) {
      if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) continue;
      const reached = reachedAt(px, py) ?? document.documentElement;
      if (reached !== host) return reached;
    }
    return null;
  }
  // A page has more ways to close, hide or cover something than it tells. So loupe asks. Showing it again puts
  // it on top. When that does not help, once is enough: a dialog that is open and hidden switches off
  // everything else on its page, until it closes.
  function look(): void {
    settle();
    const now = inTheWay();
    if (now && now !== blocker) {
      covered = true;
      settle();
    }
    const still = inTheWay();
    blocker = still;
    onBlocked(still !== null);
  }
  // These are only sooner. Something opened, and whatever opened last is on top.
  document.addEventListener(
    "toggle",
    (e) => {
      if (e.target === host) return;
      covered ||= own(e.target as Element).matches(LAYER);
      settle();
    },
    true,
  );
  // A dialog of a library, or one in a web component, takes focus when it opens.
  window.addEventListener("focusin", settle, true);

  function box(className: string, r: { left: number; top: number; width: number; height: number }): HTMLElement {
    const el = document.createElement("div");
    el.className = className;
    Object.assign(el.style, { left: px(r.left), top: px(r.top), width: px(r.width), height: px(r.height) });
    return el;
  }
  function place(): void {
    const now = popover.getBoundingClientRect();
    // For a moment it has no size, in a dialog that was just hidden.
    if (popover.hidden || !now.width) return;
    // When its element has gone, it stays where it was. It can still get longer, and has to fit the window.
    const at = anchor && own(anchor).checkVisibility() ? own(anchor).getBoundingClientRect() : { top: 0, bottom: now.top - MARGIN, left: now.left };
    const { top, left } = placePopover(at, now, { width: window.innerWidth, height: window.innerHeight }, MARGIN);
    Object.assign(popover.style, { top: px(top), left: px(left) });
  }

  return {
    // True for events that come from loupe's own drawing. Inside a closed web component their path does not
    // say so. What the mouse is on does, and for the keyboard, what has focus.
    owns(e: Event): boolean {
      if (e.composedPath().includes(host)) return true;
      const byMouse = e instanceof MouseEvent && (e.type === "mousemove" || e.detail > 0);
      return byMouse ? reachedAt(e.clientX, e.clientY) === host : root.activeElement !== null;
    },

    // Ready before the first name is read out, because screen readers miss what a new element says.
    picking(on: boolean): void {
      picking = on;
      settle();
    },

    highlight(el: Element | null, name = ""): void {
      target.replaceChildren();
      if (!el) return settle();
      subject = el;
      const r = own(el).getBoundingClientRect();
      const frame = box("target", r);
      const size = document.createElement("div");
      size.className = r.top < 22 ? "size inside" : "size";
      size.textContent = `${Math.round(r.width)} x ${Math.round(r.height)}`;
      frame.append(size);
      target.append(frame);
      settle();
      if (name) spoken.textContent = name;
    },
    announce: (text: string): void => void (spoken.textContent = text),

    // The space between two elements.
    measure(a: Element | null, b?: Element): void {
      measure.replaceChildren();
      if (!a || !b) return settle();
      const [ra, rb] = [own(a).getBoundingClientRect(), own(b).getBoundingClientRect()];
      measure.append(box("other", rb));
      const { dx, dy } = betweenGaps(ra, rb);
      const gap = (r: { left: number; top: number; width: number; height: number }, length: number, side: "borderTopWidth" | "borderLeftWidth"): void => {
        const line = box("gap", r);
        line.style[side] = "1px";
        const label = document.createElement("span");
        label.textContent = String(Math.round(length));
        line.append(label);
        measure.append(line);
      };
      if (dx !== undefined) gap({ left: Math.min(ra.right, rb.right), top: (ra.top + ra.bottom) / 2, width: dx, height: 0 }, dx, "borderTopWidth");
      if (dy !== undefined) gap({ left: (ra.left + ra.right) / 2, top: Math.min(ra.bottom, rb.bottom), width: 0, height: dy }, dy, "borderLeftWidth");
    },

    // Outline elements for a few seconds.
    mark(els: readonly Element[], ms: number): void {
      const draw = (boxes: HTMLElement[]): void => {
        marks.replaceChildren(...boxes);
        settle();
      };
      subject = els[0] ?? null;
      clearTimeout(marksTimer);
      draw(els.slice(0, 80).map((el) => box("mark", own(el).getBoundingClientRect())));
      marksTimer = window.setTimeout(() => draw([]), ms);
    },

    numbers(stops: ReadonlyArray<{ el: Element; manual: boolean }>): void {
      subject = stops[0]?.el ?? null;
      numbered = stops;
      order.replaceChildren(
        ...stops.map(({ manual }, i) => Object.assign(document.createElement("div"), { className: manual ? "order manual" : "order", textContent: String(i + 1) })),
      );
      settle();
      placeNumbers();
      const wire = stops.length ? window.addEventListener : window.removeEventListener;
      // Capturing also hears areas inside the page that scroll on their own.
      wire.call(window, "scroll", follow, true);
      wire.call(window, "resize", follow);
    },

    scanning(on: boolean): void {
      scan.replaceChildren(...(on ? [Object.assign(document.createElement("div"), { className: "scan" })] : []));
      settle();
    },

    openPopover(el: Element, name: string, html: string): void {
      const opening = popover.hidden || anchor !== el;
      anchor = el;
      popover.hidden = false;
      settle();
      popover.setAttribute("aria-label", `loupe, ${name}`);
      renderInto(popover, html, popover);
      place();
      if (opening) popover.focus({ preventScroll: true });
    },
    closePopover(): void {
      popover.hidden = true;
      popover.replaceChildren();
      anchor = null;
      // The next one can be somewhere else.
      blocker = null;
      onBlocked(false);
      settle();
    },
    isPopoverOpen: (): boolean => !popover.hidden,
    // Out of sight for a picture. It keeps its place, its open lists and keyboard focus. Two pictures
    // can overlap, and it stays away until the last one is done.
    unseen(on: boolean): void {
      pictures += on ? 1 : -1;
      all.classList.toggle("unseen", pictures > 0);
    },

    // For copying where the page has no clipboard access. Kept in here so the page cannot read it.
    copyWithSelection(text: string): boolean {
      const area = document.createElement("textarea");
      area.value = text;
      area.className = "vh";
      popover.append(area);
      const before = root.activeElement as HTMLElement | null;
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      before?.focus();
      return copied;
    },
  };
}
