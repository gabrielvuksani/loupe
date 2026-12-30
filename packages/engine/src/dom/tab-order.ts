import { activeElement, anyShadowRoot, childrenOf, elementsIn, isInert, isInside, isUsable, openModal, OVERLAY_TAG, own, saysInert } from "./selector";

// A link in a drawing can be written with an older name for its address.
const LINK = "a[*|href]";
const FIELDS = 'button, input:not([type="hidden"]), select, textarea';
export const CONTROLS = `${LINK}, ${FIELDS}, summary`;

const OWN_ORDER = "This page sets a reading order of its own (reading-flow). loupe does not follow it, so some numbers can be wrong.";
const OPENER_UNKNOWN = "loupe does not know which button opened the menu, so its numbers can be in the wrong place.";
const PAGE_UNKNOWN = "loupe cannot tell if the Tab key stops at the embedded content on this page, so the numbers after it can be too low.";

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

// Whether an element holds another page, which cannot be looked into from here. An <object> can also hold a
// picture, or show what is inside it instead. An <embed> does not say.
export function holdsPage(el: Element): boolean | "maybe" {
  if (el instanceof HTMLObjectElement) return el.contentDocument !== null || (el.contentWindow !== null && "maybe");
  if (el instanceof HTMLEmbedElement) return el.getSVGDocument() !== null || (el.matches("[src], [type]") && "maybe");
  return own(el).matches("iframe, frame");
}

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
  const modal = openModal();
  // A dialog that is open and hidden still switches off everything outside it.
  if (!modal && Array.from(elementsIn(document.documentElement, anyShadowRoot)).some((el) => own(el).matches("dialog:modal"))) return { stops: [], unsure: [] };
  const scope = modal ?? document.body;
  // The page can also have switched off its root, or its body.
  if (isInert(scope)) return { stops: [], unsure: [] };
  const unsure = new Set<string>();

  // Each shadow root and each slot has an order of its own, and takes one place in the order around it.
  // So does an open menu, right after the button that opened it, wherever it is in the HTML.
  function stopsIn(els: Iterable<Element>, menuHere?: Element): Element[] {
    const places: Array<{ tabindex: number; stops: Element[] }> = [];
    const visit = (el: Element): void => {
      if (own(el).localName === OVERLAY_TAG || saysInert(el) || (el !== menuHere && atButton.has(el))) return;
      if (setsOwnOrder(el)) unsure.add(OWN_ORDER);
      const stop = isStop(el);
      const menu = (menusOf.get(el) ?? []).flatMap((opened) => stopsIn([opened], opened));
      // A button that the Tab key skips still has its menu after it.
      const skipped = tabindexOf(el) < 0 && menu.length > 0;
      const tabindex = skipped ? 0 : tabindexOf(el);
      const here = stop && !skipped ? [el, ...menu] : menu;
      const { shadowRoot } = own(el);
      if (shadowRoot) {
        places.push({ tabindex, stops: [...(shadowRoot.delegatesFocus ? [] : here), ...stopsIn(childrenOf(shadowRoot))] });
        return;
      }
      const slotted = el instanceof HTMLSlotElement ? el.assignedElements() : [];
      if (slotted.length) places.push({ tabindex, stops: stopsIn(slotted) });
      else {
        if (here.length) places.push({ tabindex, stops: here });
        childrenOf(el).forEach(visit);
      }
    };
    for (const el of els) visit(el);
    const first = places.filter((p) => p.tabindex > 0).sort((a, b) => a.tabindex - b.tabindex);
    return [...first, ...places.filter((p) => p.tabindex === 0)].flatMap((p) => p.stops);
  }

  // The button that opened this menu. Null when a script did without naming one, which leaves the menu at its
  // own place in the order. Undefined when it opened before loupe was here, or out of its sight: a script can
  // name any button.
  function openerOf(menu: Element): Element | null | undefined {
    if (openers.has(menu)) return openers.get(menu);
    const opens = (button: HTMLButtonElement): boolean =>
      (button.popoverTargetElement === menu && button.popoverTargetAction !== "hide") || (button.commandForElement === menu && /^(show|toggle)-popover$/.test(button.command));
    const buttons = Array.from((own(menu).getRootNode() as Document | ShadowRoot).querySelectorAll<HTMLButtonElement>("[popovertarget], [commandfor]")).filter((b) => opens(b) && isUsable(b) && !isInside(b, menu));
    guessed.push(menu);
    return buttons.find((b) => b === activeElement()) ?? (buttons.length === 1 ? buttons[0] : undefined);
  }

  function isStop(el: Element): boolean {
    const { localName, parentElement } = own(el);
    const is = (selector: string): boolean => own(el).matches(selector);
    if (!own(el).checkVisibility({ checkVisibilityCSS: true }) || is(":disabled")) return false;
    if (isRadio(el)) return isRadioStop(el);
    // A dialog that scrolls is a stop itself, with or without anything to stop at inside.
    if (localName === "dialog" && isScrollArea(el)) return true;
    const page = holdsPage(el);
    if (page === "maybe" && tabindexOf(el) >= 0) unsure.add(PAGE_UNKNOWN);
    // A tabindex does not make one of these a stop when it holds no page.
    if (page || is("object, embed")) return page === true;
    if (is(`${FIELDS}, audio[controls], video[controls]`) || /^\s*[+-]?\d/.test(own(el).getAttribute("tabindex") ?? "")) return true;
    // Text that can be edited is one stop. The links in it are part of the text.
    if (isEdited(el) && !(parentElement && isEdited(parentElement))) return true;
    if (is(LINK)) return !isEdited(el);
    if (localName === "summary") return parentElement !== null && own(parentElement).localName === "details" && parentElement.querySelector(":scope > summary") === el;
    // Without a summary of its own, the browser makes one.
    if (localName === "details") return !el.querySelector(":scope > summary");
    return isScrollArea(el) && !stopsIn(childrenOf(el)).length;
  }

  // The buttons of the same group that the Tab key could reach.
  function radioGroup(radio: HTMLInputElement): HTMLInputElement[] {
    const root = radio.getRootNode() as Document | ShadowRoot;
    return Array.from(root.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(radio.name)}"]`)).filter(
      (r) => r.form === radio.form && !r.matches(":disabled") && !isInert(r) && isInside(r, scope) && tabindexOf(r) >= 0 && r.checkVisibility({ checkVisibilityCSS: true }),
    );
  }

  // A group is one stop: the chosen one. Without one that can be reached, it is the first on the way.
  const isRadio = (el: Element): el is HTMLInputElement => own(el).matches('input[type="radio"]') && (el as HTMLInputElement).name !== "";
  const isRadioStop = (radio: HTMLInputElement): boolean => radio.checked || !radioGroup(radio).some((r) => r.checked);

  // Worked out once, so that a menu is left out in one place only when it is put in at the other.
  const guessed: Element[] = [];
  const menusOf = new Map<Element, Element[]>();
  const atButton = new Set<Element>();
  for (const menu of elementsIn(document.documentElement)) {
    if (!own(menu).matches(":popover-open") || !isUsable(menu) || !isInside(menu, scope)) continue;
    const button = openerOf(menu);
    // A button that is switched off by now still has its menu after it.
    if (!button || !isUsable(button) || !isInside(button, scope) || isInside(button, menu)) continue;
    menusOf.set(button, [...(menusOf.get(button) ?? []), menu]);
    atButton.add(menu);
  }

  const stops = stopsIn([scope]);
  if (guessed.some((menu) => stops.some((el) => isInside(el, menu)))) unsure.add(OPENER_UNKNOWN);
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
  return Number.parseInt(own(el).getAttribute("tabindex") ?? "", 10) || 0;
}

// With reading-flow the Tab key goes by the layout. It only does something in these.
function setsOwnOrder(el: Element): boolean {
  const style = getComputedStyle(el) as CSSStyleDeclaration & { readingFlow?: string };
  return (style.readingFlow ?? "normal") !== "normal" && /flex|grid|block|flow-root/.test(style.display) && own(el).checkVisibility();
}

// Drawings do not know it themselves.
function isEdited(el: Element): boolean {
  for (let n: Element | null = el; n; n = own(n).parentElement) if (n instanceof HTMLElement) return own(n).isContentEditable;
  return false;
}

// Chrome also stops at an area that scrolls when nothing inside it can be reached.
function isScrollArea(el: Element): boolean {
  const { scrollHeight, clientHeight, scrollWidth, clientWidth } = own(el);
  if (el === document.body || (scrollHeight <= clientHeight && scrollWidth <= clientWidth)) return false;
  const { overflowX, overflowY } = getComputedStyle(el);
  const scrolls = (overflow: string): boolean => overflow === "auto" || overflow === "scroll";
  return (scrolls(overflowY) && scrollHeight > clientHeight) || (scrolls(overflowX) && scrollWidth > clientWidth);
}
