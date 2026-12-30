import type { ElementSnapshot, PageSnapshot, SourceLocation } from "../types";
import { hundredths } from "../system";
import { childrenOf, describe, elementsIn, idOf, isClear, isSeen, letterColor, OVERLAY_TAG, own, showsText } from "./selector";
import { removeCopies, TYPED, typedIn, withoutCopies } from "./typed";

const IDENTIFYING_ATTRS = ["id", "data-testid", "data-test", "data-cy", "name", "type", "href", "aria-label", "placeholder", "role", "title", "for"];
const LANDMARKS = new Set(["header", "nav", "main", "footer", "aside", "section", "article", "form", "ul", "ol", "table"]);
const BUTTON_INPUTS = "[type=submit], [type=button], [type=reset]";

// Everything an agent needs to find this element in the source, except its role and name.
export function captureElement(el: Element, typed: readonly string[]): ElementSnapshot {
  const cs = getComputedStyle(el);
  const { localName, parentElement } = own(el);
  const rect = own(el).getBoundingClientRect();
  const safe = withoutTyped(el, typed);
  const text = (own(safe).textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const source = sourceOf(el);
  const attrs = attrsOf(safe);
  const ancestors = ancestorsOf(el);
  const twins = (parentElement ? childrenOf(parentElement) : []).filter((c) => own(c).localName === localName);
  const snapshot: ElementSnapshot = {
    ...describe(el),
    tag: localName,
    styles: {
      color: cs.color,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      fontFamily: cs.fontFamily,
      lineHeight: cs.lineHeight,
      padding: cs.padding,
      margin: cs.margin,
      borderRadius: cs.borderRadius,
      display: cs.display,
    },
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    outerHTML: own(safe).outerHTML.slice(0, 600),
  };
  if (!isClear(cs.backgroundColor)) snapshot.styles.backgroundColor = cs.backgroundColor;
  if (text) snapshot.text = text;
  if (source) snapshot.source = source;
  if (Object.keys(attrs).length) snapshot.attrs = attrs;
  if (ancestors.length) snapshot.ancestors = ancestors;
  if (twins.length > 1) snapshot.nth = { index: twins.indexOf(el) + 1, total: twins.length };
  return snapshot;
}

// A copy of an element with nothing in it that a person typed.
function withoutTyped(el: Element, typed: readonly string[]): Element {
  // A document with no window: copying a custom element into it does not run its code.
  const copy = document.implementation.createHTMLDocument("").importNode(el, true);
  const fields = [...(own(copy).matches(TYPED) ? [copy] : []), ...own(copy).querySelectorAll(TYPED)];
  if (own(el).closest(TYPED)) fields.push(copy);
  for (const field of fields) {
    own(field).removeAttribute("value");
    own(field).replaceChildren();
  }
  for (const other of own(copy).querySelectorAll(`script, style, ${OVERLAY_TAG}`)) other.remove();
  removeCopies(copy, typed);
  return copy;
}

// axe reads typed text as part of a name: from the element itself, from a field inside it, or from
// the labels and other elements that name it. A name that could hold any is built again without.
export function nameWithoutTyped(name: string, el: Element, typed: readonly string[]): string {
  const root = own(el).getRootNode() as Document | ShadowRoot;
  const pointedAt = (own(el).getAttribute("aria-labelledby") ?? "").split(/\s+/).flatMap((id) => (id && root.getElementById(id)) || []);
  const labels = Array.from((own(el) as HTMLInputElement).labels ?? []);
  const tidy = (text: string): string => withoutCopies(text, typed).replace(/\s+/g, " ").trim();
  if (![el, ...pointedAt, ...labels].some(holdsTyped)) return tidy(name);
  const written = (source: Element): string => own(source).getAttribute("aria-label") ?? own(withoutTyped(source, typed)).textContent ?? "";
  const read = (sources: Element[]): string => tidy(sources.map(written).join(" "));
  const attr = (name: string): string => tidy(own(el).getAttribute(name) ?? "");
  return read(pointedAt) || attr("aria-label") || read(labels) || read([el]) || attr("title") || attr("placeholder");
}

function holdsTyped(source: Element): boolean {
  if (own(source).parentElement?.closest(TYPED)) return true;
  for (const el of elementsIn(source)) {
    if (own(el).matches(TYPED) && typedIn(el).some(Boolean)) return true;
  }
  return false;
}

// Written into the page by dev tools: data-source="src/Hero.tsx:42", or a Vite inspector plugin.
function sourceOf(el: Element): SourceLocation | undefined {
  const raw = own(el).getAttribute("data-source") ?? own(el).getAttribute("data-inspector-relative-path");
  const m = raw?.match(/^([^\s:]+\.\w+)(?::(\d+))?(?::\d+)?$/);
  if (!m) return undefined;
  const line = Number(m[2] ?? own(el).getAttribute("data-inspector-line"));
  return line > 0 ? { file: m[1]!, line } : { file: m[1]! };
}

function attrsOf(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of own(el).matches(`input:is(${BUTTON_INPUTS})`) ? [...IDENTIFYING_ATTRS, "value"] : IDENTIFYING_ATTRS) {
    const value = own(el).getAttribute(name);
    if (value?.trim()) out[name] = value.slice(0, 80);
  }
  return out;
}

// The nearest ancestors worth naming: landmarks, and anything with an id, role or class.
function ancestorsOf(el: Element): NonNullable<ElementSnapshot["ancestors"]> {
  const path: NonNullable<ElementSnapshot["ancestors"]> = [];
  for (let n = own(el).parentElement; n && own(n).localName !== "html" && path.length < 4; n = own(n).parentElement) {
    const { localName: tag, classList } = own(n);
    const id = idOf(n) || undefined;
    const role = own(n).getAttribute("role") || undefined;
    const cls = classList[0];
    if (LANDMARKS.has(tag) || id || role || cls) {
      path.unshift({ tag, ...(id ? { id } : {}), ...(cls ? { cls } : {}), ...(role ? { role } : {}) });
    }
  }
  return path;
}

// The fonts, sizes, colors and spacing a visitor sees. Fonts and text colors come from the elements
// that hold text themselves. Backgrounds and spacing also come from what is around them.
export function capturePage(): PageSnapshot {
  const fontFamilies = new Set<string>();
  const fontSizesPx = new Set<number>();
  const fontWeights = new Set<number>();
  const textColors = new Set<string>();
  const spacings = new Set<number>();
  const colorCount = new Map<string, number>();
  const count = (color: string): void => {
    if (!isClear(color)) colorCount.set(color, (colorCount.get(color) ?? 0) + 1);
  };
  for (const el of elementsIn(document.body)) {
    if (!own(el).textContent?.trim() || !isSeen(el)) continue;
    const cs = getComputedStyle(el);
    if (showsText(el)) {
      const family = cs.fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
      if (family) fontFamilies.add(family);
      fontSizesPx.add(hundredths(Number.parseFloat(cs.fontSize)));
      fontWeights.add(Number(cs.fontWeight));
      const color = letterColor(el);
      if (color) {
        textColors.add(color);
        count(color);
      }
    }
    count(cs.backgroundColor);
    for (const value of [cs.marginTop, cs.paddingTop, cs.columnGap]) {
      const n = Number.parseFloat(value);
      if (n > 0) spacings.add(hundredths(n));
    }
  }
  return {
    fontFamilies: [...fontFamilies],
    fontSizesPx: [...fontSizesPx],
    fontWeights: [...fontWeights],
    textColors: [...textColors],
    spacings: [...spacings],
    colorUsage: [...colorCount].map(([color, n]) => ({ color, count: n })),
  };
}
