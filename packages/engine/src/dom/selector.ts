import { parseColor } from "../contrast";

// The element that holds loupe's own drawing on the page. Never checked or picked.
export const OVERLAY_TAG = "loupe-overlay";
// The color filter behind the color blindness preview. The checks look past it.
export const VISION_FILTER_ID = "loupe-color-vision";

const ofItself: ProxyHandler<HTMLFormElement> = {
  get(form, name) {
    const answer: unknown = Reflect.get(HTMLFormElement.prototype, name, form);
    return typeof answer === "function" ? answer.bind(form) : answer;
  },
};
// A form answers to the names of its fields: with a field called "matches", form.matches is that field and
// no longer a function. This asks the form itself. loupe asks every element of a page through here, because
// each one can be such a form. Only for asking: the element itself is still the one to compare or pass on.
export const own = <T extends Node>(node: T): T => (node instanceof HTMLFormElement ? (new Proxy<HTMLFormElement>(node, ofItself) as Node as T) : node);

export function childrenOf(parent: ParentNode & Node): Element[] {
  const children: Element[] = [];
  for (let c = own(parent).firstElementChild; c; c = own(c).nextElementSibling) children.push(c);
  return children;
}
export const idOf = (el: Element): string => own(el).getAttribute("id") ?? "";

// What one check saw. The page can change later, and then the same selector can match another
// element. These are the ones the check really looked at.
export interface Seen {
  // The elements it found something about, by selector.
  elements: Map<string, WeakRef<Element>>;
  // The rules an element passed. Only a check of one element fills this in. A rule that is not here
  // failed, could not decide, or did not look at the element at all.
  passed: Array<{ ruleId: string; el: WeakRef<Element> }>;
}
export const nothingSeen = (): Seen => ({ elements: new Map(), passed: [] });
export function seenElement(seen: Seen, selector: string): Element | null {
  const el = seen.elements.get(selector)?.deref();
  return el && own(el).isConnected ? el : null;
}

// The element around this one, or around a text, as it is shown: also out of a slot, and from the top of a shadow
// root to the element that holds it.
export function parentOf(node: Element | Text): Element | null {
  const { assignedSlot, parentElement } = own(node);
  if (assignedSlot || parentElement) return assignedSlot ?? parentElement;
  const root = own(node).getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

export function isInside(el: Element, outer: Element): boolean {
  for (let n: Element | null = el; n; n = parentOf(n)) if (n === outer) return true;
  return false;
}

// Like closest(), but as it is shown.
export function closestAround(el: Element, matches: (n: Element) => boolean): Element | null {
  for (let n: Element | null = el; n; n = parentOf(n)) if (matches(n)) return n;
  return null;
}

// The element with keyboard focus, also inside open shadow roots.
export function activeElement(): Element | null {
  let el = document.activeElement;
  for (let inner = el; inner; inner = own(inner).shadowRoot?.activeElement ?? null) el = inner;
  return el;
}

// What the browser says about an element itself: by an attribute or a style, a page can switch it off for the
// mouse and the keyboard. Browsers from before that style only have the attribute.
export function saysInert(el: Element): boolean {
  const { interactivity } = getComputedStyle(el) as CSSStyleDeclaration & { interactivity?: string };
  return interactivity === undefined ? own(el).hasAttribute("inert") : interactivity === "inert";
}
// Switched off, on its own or with something around it. What is around an open modal dialog does not reach
// into it. This says nothing about being outside of one.
export function isInert(el: Element): boolean {
  const decides = closestAround(el, (n) => saysInert(n) || own(n).matches("dialog:modal"));
  return decides !== null && saysInert(decides);
}

// A dialog or a menu counts as open when a person can see it and use it. A page can hide one or switch it
// off, and leave it where it is.
export const isUsable = (el: Element): boolean => own(el).checkVisibility({ checkVisibilityCSS: true }) && !isInert(el);
const isModal = (el: Element): boolean => own(el).matches("dialog:modal") && isUsable(el);

// What a press at this point would reach, also inside web components.
function reachedAt(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  for (let inner = el; inner; ) {
    el = inner;
    inner = anyShadowRoot(el)?.elementFromPoint(x, y) ?? null;
    if (inner === el) break;
  }
  return el;
}

// The modal dialog that is on top, or null when there is none that a person can use. While it is open, everything outside it is out of reach.
// With several open, nothing in the HTML says which one that is. What a press in the middle of the
// window reaches does: it is in that dialog, or on the space around it, or there is no open dialog.
export function openModal(): Element | null {
  const { innerWidth, innerHeight } = window;
  const reached = reachedAt(innerWidth / 2, innerHeight / 2);
  const top = reached && closestAround(reached, isModal);
  if (top || (reached && reached !== document.documentElement)) return top;
  // An empty page, or a dialog that lets a press beside it through.
  const open = Array.from(elementsIn(document.documentElement, anyShadowRoot)).filter(isModal).reverse();
  const isOnTop = (dialog: Element): boolean => {
    const { left, top, width, height } = dialog.getBoundingClientRect();
    const el = reachedAt(left + width / 2, top + height / 2);
    return el !== null && closestAround(el, isModal) === dialog;
  };
  const focused = activeElement();
  return open.find(isOnTop) ?? open.find((dialog) => focused !== null && isInside(focused, dialog)) ?? open[0] ?? null;
}

export function isShown(el: Element): boolean {
  if (!own(el).checkVisibility({ checkVisibilityCSS: true })) return false;
  const { width, height } = own(el).getBoundingClientRect();
  return width > 0 && height > 0;
}

// What a visitor sees. Text for screen readers only is often squeezed into one pixel.
export function isSeen(el: Element): boolean {
  const { width, height } = own(el).getBoundingClientRect();
  return width > 1 && height > 1 && own(el).checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
}

// Text of its own that a visitor sees. Clear text only shows when it is cut out of a background.
export function showsText(el: Element): boolean {
  if (!ownText(el) || !isSeen(el)) return false;
  return letterFill(el) !== "none" && (!isClear(letterFill(el)) || getComputedStyle(el).backgroundClip.includes("text"));
}

// What the letters are filled with. The color property says it only when nothing else does. In a drawing
// the fill can be faded out by itself.
function letterFill(el: Element): string {
  const { fill, fillOpacity, webkitTextFillColor } = getComputedStyle(el);
  if (!(el instanceof SVGElement)) return webkitTextFillColor;
  return Number(fillOpacity) === 0 ? "none" : fill;
}

// The color of the letters. Null when they have none of their own, like letters cut out of a gradient.
export function letterColor(el: Element): string | null {
  const fill = letterFill(el);
  return parseColor(fill)?.alpha ? fill : null;
}

export function isClear(color: string): boolean {
  return parseColor(color)?.alpha === 0;
}

// The text directly inside an element, not in its children.
export function ownText(el: Element): string {
  let text = "";
  for (const node of own(el).childNodes) if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
  return text.trim();
}

type RootOf = (el: Element) => ShadowRoot | null;
const openRoot: RootOf = (el) => own(el).shadowRoot;
// Also a closed one, where Chrome lets an extension look. For what a page hides from its own scripts, and
// not for the checks: those see the same page everywhere.
export const anyShadowRoot: RootOf = (el) => {
  const { chrome } = globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: RootOf } } };
  return own(el).shadowRoot ?? (el instanceof HTMLElement ? (chrome?.dom?.openOrClosedShadowRoot?.(el) ?? null) : null);
};

// Every element at or under `scope`, through open shadow roots, without loupe's own.
export function* elementsIn(scope: Element | ShadowRoot, rootOf = openRoot): Generator<Element> {
  if (scope instanceof Element) {
    if (own(scope).localName === OVERLAY_TAG) return;
    yield scope;
    const root = rootOf(scope);
    if (root) yield* elementsIn(root, rootOf);
  }
  for (const child of childrenOf(scope)) yield* elementsIn(child, rootOf);
}
