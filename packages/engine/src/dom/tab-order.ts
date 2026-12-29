import { childrenOf, OVERLAY_TAG } from "./selector";

const NATIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, iframe, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"])';

export interface TabStop {
  el: Element;
  // It has a tabindex above 0, which moves it ahead of the rest.
  manual: boolean;
}

// Every stop of the Tab key on this page, in the order it visits them. It follows what Chrome does,
// and the tests compare it with real key presses. Stops inside frames cannot be seen from here.
export function tabStops(): TabStop[] {
  // While a modal dialog is open, everything outside it is out of reach.
  const dialog = Array.from(document.querySelectorAll("dialog:modal")).at(-1);
  return stopsIn([dialog ?? document.body]).map((el) => ({ el, manual: tabindexOf(el) > 0 }));
}

// Each shadow root and each slot has an order of its own, and takes one place in the order around it.
function stopsIn(els: Iterable<Element>): Element[] {
  const places: Array<{ tabindex: number; stops: Element[] }> = [];
  const visit = (el: Element): void => {
    if (el.localName === OVERLAY_TAG || el.hasAttribute("inert")) return;
    const tabindex = tabindexOf(el);
    const own = isStop(el) ? [el] : [];
    if (el.shadowRoot) {
      const stops = [...(el.shadowRoot.delegatesFocus ? [] : own), ...stopsIn(childrenOf(el.shadowRoot))];
      places.push({ tabindex, stops });
      return;
    }
    const slotted = el instanceof HTMLSlotElement ? el.assignedElements() : [];
    if (slotted.length) places.push({ tabindex, stops: stopsIn(slotted) });
    else {
      if (own.length) places.push({ tabindex, stops: own });
      childrenOf(el).forEach(visit);
    }
  };
  for (const el of els) visit(el);
  const first = places.filter((p) => p.tabindex > 0).sort((a, b) => a.tabindex - b.tabindex);
  return [...first, ...places.filter((p) => p.tabindex === 0)].flatMap((p) => p.stops);
}

// As written in the HTML. 0 when there is none, because this is only asked about possible stops.
function tabindexOf(el: Element): number {
  return Number.parseInt(el.getAttribute("tabindex") ?? "", 10) || 0;
}

function isStop(el: Element): boolean {
  if (!el.checkVisibility({ checkVisibilityCSS: true }) || el.matches(":disabled")) return false;
  if (el.matches('input[type="radio"]')) return isRadioStop(el as HTMLInputElement);
  if (el.matches(NATIVE) || /^\s*-?\d/.test(el.getAttribute("tabindex") ?? "")) return true;
  if (el.localName === "summary") return el.parentElement?.querySelector(":scope > summary") === el && el.parentElement.localName === "details";
  return isScrollArea(el) && !stopsIn(childrenOf(el)).length;
}

// A group of radio buttons is one stop: the chosen one, or the first when none is.
function isRadioStop(radio: HTMLInputElement): boolean {
  if (!radio.name) return true;
  const root = radio.getRootNode() as Document | ShadowRoot;
  const group = Array.from(root.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(radio.name)}"]`)).filter((r) => r.form === radio.form);
  const chosen = group.find((r) => r.checked) ?? group.find((r) => !r.matches(":disabled") && r.checkVisibility({ checkVisibilityCSS: true }));
  return chosen === radio;
}

// Chrome also stops at an area that scrolls when nothing inside it can be reached.
function isScrollArea(el: Element): boolean {
  if (el === document.body || (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)) return false;
  const { overflowX, overflowY } = getComputedStyle(el);
  const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";
  return (scrolls(overflowY) && el.scrollHeight > el.clientHeight) || (scrolls(overflowX) && el.scrollWidth > el.clientWidth);
}
