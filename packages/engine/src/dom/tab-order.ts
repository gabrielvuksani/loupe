import { activeElement, childrenOf, closestAround, isInside, openModal, OVERLAY_TAG } from "./selector";

const NATIVE = 'button, input:not([type="hidden"]), select, textarea, iframe, audio[controls], video[controls]';

const OWN_ORDER = "This page sets a reading order of its own (reading-flow). loupe does not follow it, so some numbers can be wrong.";
const OPENER_UNKNOWN = "loupe does not know which button opened the menu, so its numbers can be in the wrong place.";

export interface TabStop {
  el: Element;
  // It has a tabindex above 0, which moves it ahead of the rest.
  manual: boolean;
}
export interface TabOrder {
  stops: TabStop[];
  // Why the order can be another one, in words for people. Usually empty.
  unsure: string[];
}
// What opened each menu, as the browser said when it did. Null when that was a script.
export type Openers = WeakMap<Element, Element | null>;

const menuOf = (button: Element): Element | null => (button as HTMLButtonElement).popoverTargetElement ?? (button as HTMLButtonElement).commandForElement ?? null;

// Listens from now on. The page itself does not say later which of several buttons it was.
export function rememberOpeners(): Openers {
  const openers: Openers = new WeakMap();
  // A menu inside a web component tells nobody outside that it opens. The press on its button is heard.
  document.addEventListener(
    "click",
    (e) => {
      const button = e.composedPath().find((n): n is Element => n instanceof Element && menuOf(n) !== null);
      if (button) openers.set(menuOf(button)!, button);
    },
    true,
  );
  document.addEventListener(
    "beforetoggle",
    (e) => {
      if (e.newState === "open") openers.set(e.target as Element, (e as ToggleEvent & { source?: Element | null }).source ?? null);
    },
    true,
  );
  return openers;
}

// Every stop of the Tab key on this page, in the order it visits them. It follows what Chrome does,
// and the tests compare it with real key presses. Stops inside frames cannot be seen from here.
export function tabOrder(openers: Openers = new WeakMap()): TabOrder {
  const scope = openModal() ?? document.body;
  const unsure = new Set<string>();

  // Each shadow root and each slot has an order of its own, and takes one place in the order around it.
  // So does an open menu, right after the button that opened it, wherever it is in the HTML.
  function stopsIn(els: Iterable<Element>, menuHere?: Element): Element[] {
    const places: Array<{ tabindex: number; stops: Element[] }> = [];
    const visit = (el: Element): void => {
      if (el.localName === OVERLAY_TAG || el.hasAttribute("inert") || (el !== menuHere && openerOf(el))) return;
      const stop = isStop(el);
      const opened = stop ? menuOf(el) : null;
      const menu = opened && openerOf(opened) === el ? stopsIn([opened], opened) : [];
      // A button that the Tab key skips still has its menu after it.
      const skipped = tabindexOf(el) < 0 && menu.length > 0;
      const tabindex = skipped ? 0 : tabindexOf(el);
      const own = stop && !skipped ? [el, ...menu] : menu;
      if (el.shadowRoot) {
        places.push({ tabindex, stops: [...(el.shadowRoot.delegatesFocus ? [] : own), ...stopsIn(childrenOf(el.shadowRoot))] });
        return;
      }
      const slotted = el instanceof HTMLSlotElement ? el.assignedElements() : [];
      if (slotted.length) places.push({ tabindex, stops: stopsIn(slotted) });
      else {
        if (own.length) places.push({ tabindex, stops: own });
        if (setsOwnOrder(el)) unsure.add(OWN_ORDER);
        childrenOf(el).forEach(visit);
      }
    };
    for (const el of els) visit(el);
    const first = places.filter((p) => p.tabindex > 0).sort((a, b) => a.tabindex - b.tabindex);
    return [...first, ...places.filter((p) => p.tabindex === 0)].flatMap((p) => p.stops);
  }

  // The button that opened this menu. Null when it is no open menu, or when a script opened it, which
  // leaves it at its own place in the order.
  function openerOf(menu: Element): Element | null {
    if (!menu.matches(":popover-open")) return null;
    const known = openers.get(menu);
    if (known !== undefined) return known && isStop(known) && !isInside(known, menu) ? known : null;
    const opens = (button: HTMLButtonElement): boolean =>
      (button.popoverTargetElement === menu && button.popoverTargetAction !== "hide") || (button.commandForElement === menu && /^(show|toggle)-popover$/.test(button.command));
    const buttons = Array.from((menu.getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLButtonElement>("[popovertarget], [commandfor]")).filter((b) => opens(b) && isStop(b) && !isInside(b, menu));
    // It was open before loupe was here. This is the likely one.
    if (buttons.length) unsure.add(OPENER_UNKNOWN);
    return buttons.find((b) => b === activeElement()) ?? (buttons.length === 1 ? buttons[0]! : null);
  }

  function isStop(el: Element): boolean {
    if (!el.checkVisibility({ checkVisibilityCSS: true }) || el.matches(":disabled")) return false;
    if (isRadio(el)) return isRadioStop(el);
    // A dialog that scrolls is a stop itself, with or without anything to stop at inside.
    if (el.localName === "dialog" && isScrollArea(el)) return true;
    if (el.matches(NATIVE) || /^\s*[+-]?\d/.test(el.getAttribute("tabindex") ?? "")) return true;
    const { isContentEditable, parentElement } = el as HTMLElement;
    // Text that can be edited is one stop. The links in it are part of the text.
    if (isContentEditable && !parentElement?.isContentEditable) return true;
    if (el.matches("a[href]")) return !isContentEditable;
    if (el.localName === "summary") return parentElement?.querySelector(":scope > summary") === el && parentElement.localName === "details";
    // Without a summary of its own, the browser makes one.
    if (el.localName === "details") return !el.querySelector(":scope > summary");
    return isScrollArea(el) && !stopsIn(childrenOf(el)).length;
  }

  // The buttons of the same group that the Tab key could reach.
  function radioGroup(radio: HTMLInputElement): HTMLInputElement[] {
    const root = radio.getRootNode() as Document | ShadowRoot;
    const isInert = (el: Element): boolean => el.hasAttribute("inert");
    return Array.from(root.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(radio.name)}"]`)).filter(
      (r) => r.form === radio.form && !r.matches(":disabled") && !closestAround(r, isInert) && isInside(r, scope) && tabindexOf(r) >= 0 && r.checkVisibility({ checkVisibilityCSS: true }),
    );
  }

  // A group is one stop: the chosen one. Without one that can be reached, it is the first on the way.
  const isRadio = (el: Element): el is HTMLInputElement => el.matches('input[type="radio"]') && (el as HTMLInputElement).name !== "";
  const isRadioStop = (radio: HTMLInputElement): boolean => radio.checked || !radioGroup(radio).some((r) => r.checked);
  const stops = stopsIn([scope]);
  const counted = new Set<Element>();
  const once = stops.filter((el) => {
    if (counted.has(el)) return false;
    if (isRadio(el)) for (const other of radioGroup(el)) counted.add(other);
    return true;
  });

  return { stops: once.map((el) => ({ el, manual: tabindexOf(el) > 0 })), unsure: [...unsure] };
}

// As written in the HTML. 0 when there is none, because this is only asked about possible stops.
function tabindexOf(el: Element): number {
  return Number.parseInt(el.getAttribute("tabindex") ?? "", 10) || 0;
}

// With reading-flow the Tab key goes by the layout. It only does something in these.
function setsOwnOrder(el: Element): boolean {
  const style = getComputedStyle(el) as CSSStyleDeclaration & { readingFlow?: string };
  return (style.readingFlow ?? "normal") !== "normal" && /flex|grid|block|flow-root/.test(style.display) && el.childElementCount > 1 && el.checkVisibility();
}

// Chrome also stops at an area that scrolls when nothing inside it can be reached.
function isScrollArea(el: Element): boolean {
  if (el === document.body || (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)) return false;
  const { overflowX, overflowY } = getComputedStyle(el);
  const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";
  return (scrolls(overflowY) && el.scrollHeight > el.clientHeight) || (scrolls(overflowX) && el.scrollWidth > el.clientWidth);
}
