import { activeElement, childrenOf, isInside, openModal, OVERLAY_TAG } from "./selector";

const NATIVE = 'button, input:not([type="hidden"]), select, textarea, iframe, audio[controls], video[controls]';

export interface TabStop {
  el: Element;
  // It has a tabindex above 0, which moves it ahead of the rest.
  manual: boolean;
}

// Every stop of the Tab key on this page, in the order it visits them. It follows what Chrome does,
// and the tests compare it with real key presses. Stops inside frames cannot be seen from here.
export function tabStops(): TabStop[] {
  return stopsIn([openModal() ?? document.body]).map((el) => ({ el, manual: tabindexOf(el) > 0 }));
}

// Each shadow root and each slot has an order of its own, and takes one place in the order around it.
// So does an open menu, right after the button that opened it, wherever it is in the HTML.
function stopsIn(els: Iterable<Element>): Element[] {
  const places: Array<{ tabindex: number; stops: Element[] }> = [];
  const visit = (el: Element): void => {
    if (el.localName === OVERLAY_TAG || el.hasAttribute("inert") || openerOf(el)) return;
    const tabindex = tabindexOf(el);
    const own = isStop(el) ? [el, ...stopsInMenuOf(el)] : [];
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

function stopsInMenuOf(button: Element): Element[] {
  const { popoverTargetElement, commandForElement } = button as HTMLButtonElement;
  const menu = popoverTargetElement ?? commandForElement;
  return menu && openerOf(menu) === button ? stopsIn(childrenOf(menu)) : [];
}

// The button that opened this menu. Null when it is no open menu, or when a script opened it, which
// leaves it at its own place in the order. The page does not say which of several buttons it was,
// unless one still has keyboard focus.
function openerOf(menu: Element): Element | null {
  if (!menu.matches(":popover-open")) return null;
  const opens = (button: HTMLButtonElement): boolean =>
    (button.popoverTargetElement === menu && button.popoverTargetAction !== "hide") || (button.commandForElement === menu && /^(show|toggle)-popover$/.test(button.command));
  const buttons = Array.from((menu.getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLButtonElement>("[popovertarget], [commandfor]")).filter((b) => opens(b) && isStop(b) && !isInside(b, menu));
  return buttons.find((b) => b === activeElement()) ?? (buttons.length === 1 ? buttons[0]! : null);
}

// As written in the HTML. 0 when there is none, because this is only asked about possible stops.
function tabindexOf(el: Element): number {
  return Number.parseInt(el.getAttribute("tabindex") ?? "", 10) || 0;
}

function isStop(el: Element): boolean {
  if (!el.checkVisibility({ checkVisibilityCSS: true }) || el.matches(":disabled")) return false;
  if (el.matches('input[type="radio"]')) return isRadioStop(el as HTMLInputElement);
  if (el.matches(NATIVE) || /^\s*[+-]?\d/.test(el.getAttribute("tabindex") ?? "")) return true;
  // Text that can be edited is one stop, with everything editable inside it. That includes its links.
  if ((el as HTMLElement).isContentEditable) return !el.parentElement?.isContentEditable;
  if (el.matches("a[href]")) return true;
  if (el.localName === "summary") return el.parentElement?.querySelector(":scope > summary") === el && el.parentElement.localName === "details";
  // Without a summary of its own, the browser makes one.
  if (el.localName === "details") return !el.querySelector(":scope > summary");
  return isScrollArea(el) && !stopsIn(childrenOf(el)).length;
}

// A group of radio buttons is one stop: the chosen one, or the first when that one cannot be reached.
function isRadioStop(radio: HTMLInputElement): boolean {
  if (!radio.name) return true;
  const root = radio.getRootNode() as Document | ShadowRoot;
  const group = Array.from(root.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(radio.name)}"]`)).filter(
    (r) => r.form === radio.form && !r.matches(":disabled, [inert] *") && tabindexOf(r) >= 0 && r.checkVisibility({ checkVisibilityCSS: true }),
  );
  return (group.find((r) => r.checked) ?? group[0]) === radio;
}

// Chrome also stops at an area that scrolls when nothing inside it can be reached.
function isScrollArea(el: Element): boolean {
  if (el === document.body || (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)) return false;
  const { overflowX, overflowY } = getComputedStyle(el);
  const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";
  return (scrolls(overflowY) && el.scrollHeight > el.clientHeight) || (scrolls(overflowX) && el.scrollWidth > el.clientWidth);
}
