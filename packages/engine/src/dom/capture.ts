import { parseColor } from "../contrast";
import type { ElementSnapshot, PageSnapshot, SourceLocation } from "../types";
import { hundredths } from "../system";
import { childrenOf, describe, elementsIn, idOf, OVERLAY_TAG, ownText } from "./selector";

const IDENTIFYING_ATTRS = ["id", "data-testid", "data-test", "data-cy", "name", "type", "href", "aria-label", "placeholder", "role", "title", "for"];
const LANDMARKS = new Set(["header", "nav", "main", "footer", "aside", "section", "article", "form", "ul", "ol", "table"]);
const BUTTON_INPUTS = "[type=submit], [type=button], [type=reset]";
// Fields that hold what a person typed. Their values never leave the page.
const TYPED = `input:not(${BUTTON_INPUTS}), textarea, [contenteditable]:not([contenteditable="false"])`;

// Everything an agent needs to find this element in the source, except its role and name.
export function captureElement(el: Element): ElementSnapshot {
  const cs = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const safe = withoutTypedValues(el);
  const text = (safe.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const source = sourceOf(el);
  const attrs = attrsOf(el);
  const ancestors = ancestorsOf(el);
  const twins = (el.parentElement ? childrenOf(el.parentElement) : []).filter((c) => c.localName === el.localName);
  const snapshot: ElementSnapshot = {
    ...describe(el),
    tag: el.localName,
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
    outerHTML: safe.outerHTML.slice(0, 600),
  };
  if (!isClear(cs.backgroundColor)) snapshot.styles.backgroundColor = cs.backgroundColor;
  if (text) snapshot.text = text;
  if (source) snapshot.source = source;
  if (Object.keys(attrs).length) snapshot.attrs = attrs;
  if (ancestors.length) snapshot.ancestors = ancestors;
  if (twins.length > 1) snapshot.nth = { index: twins.indexOf(el) + 1, total: twins.length };
  return snapshot;
}

function withoutTypedValues(el: Element): Element {
  // A document with no window: copying a custom element into it does not run its code.
  const copy = document.implementation.createHTMLDocument("").importNode(el, true);
  const fields = [...(copy.matches(TYPED) ? [copy] : []), ...copy.querySelectorAll(TYPED)];
  if (el.closest(TYPED)) fields.push(copy);
  for (const field of fields) {
    field.removeAttribute("value");
    field.textContent = "";
  }
  for (const other of copy.querySelectorAll(`script, style, ${OVERLAY_TAG}`)) other.remove();
  return copy;
}

// axe reads typed text as part of a name: from the element itself, from a field inside it, or from
// the labels and other elements that name it. A name that could hold any is built again without.
export function nameWithoutTyped(name: string, el: Element): string {
  const root = el.getRootNode() as Document | ShadowRoot;
  const pointedAt = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).flatMap((id) => (id && root.getElementById(id)) || []);
  const labels = Array.from((el as HTMLInputElement).labels ?? []);
  if (![el, ...pointedAt, ...labels].some(holdsTyped)) return name;
  const written = (source: Element): string => source.getAttribute("aria-label") ?? withoutTypedValues(source).textContent ?? "";
  const read = (sources: Element[]): string => sources.map(written).join(" ").replace(/\s+/g, " ").trim();
  return read(pointedAt) || el.getAttribute("aria-label") || read(labels) || read([el]) || el.getAttribute("title") || el.getAttribute("placeholder") || "";
}

function holdsTyped(source: Element): boolean {
  if (source.parentElement?.closest(TYPED)) return true;
  for (const el of elementsIn(source)) {
    // The value of a checkbox comes from the page.
    if (el.matches(TYPED) && !el.matches("[type=checkbox], [type=radio]") && ((el as HTMLInputElement).value ?? el.textContent)) return true;
  }
  return false;
}

// Written into the page by dev tools: data-source="src/Hero.tsx:42", or a Vite inspector plugin.
function sourceOf(el: Element): SourceLocation | undefined {
  const raw = el.getAttribute("data-source") ?? el.getAttribute("data-inspector-relative-path");
  const m = raw?.match(/^([^\s:]+\.\w+)(?::(\d+))?(?::\d+)?$/);
  if (!m) return undefined;
  const line = Number(m[2] ?? el.getAttribute("data-inspector-line"));
  return line > 0 ? { file: m[1]!, line } : { file: m[1]! };
}

function attrsOf(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of el.matches(`input:is(${BUTTON_INPUTS})`) ? [...IDENTIFYING_ATTRS, "value"] : IDENTIFYING_ATTRS) {
    const value = el.getAttribute(name);
    if (value) out[name] = value.slice(0, 80);
  }
  return out;
}

// The nearest ancestors worth naming: landmarks, and anything with an id, role or class.
function ancestorsOf(el: Element): NonNullable<ElementSnapshot["ancestors"]> {
  const path: NonNullable<ElementSnapshot["ancestors"]> = [];
  for (let n = el.parentElement; n && n.localName !== "html" && path.length < 4; n = n.parentElement) {
    const id = idOf(n) || undefined;
    const role = n.getAttribute("role") || undefined;
    const cls = n.classList[0];
    if (LANDMARKS.has(n.localName) || id || role || cls) {
      path.unshift({ tag: n.localName, ...(id ? { id } : {}), ...(cls ? { cls } : {}), ...(role ? { role } : {}) });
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
    if (!el.textContent?.trim() || !isSeen(el)) continue;
    const cs = getComputedStyle(el);
    if (ownText(el)) {
      const family = cs.fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
      if (family) fontFamilies.add(family);
      fontSizesPx.add(hundredths(Number.parseFloat(cs.fontSize)));
      fontWeights.add(Number(cs.fontWeight));
      textColors.add(cs.color);
      count(cs.color);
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

// Text for screen readers only is often squeezed into one pixel.
function isSeen(el: Element): boolean {
  const { width, height } = el.getBoundingClientRect();
  return width > 1 && height > 1 && el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
}

function isClear(color: string): boolean {
  return parseColor(color)?.alpha === 0;
}
