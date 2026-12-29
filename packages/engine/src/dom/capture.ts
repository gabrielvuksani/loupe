import { parseColor } from "../contrast";
import type { ElementSnapshot, PageSnapshot, SourceLocation } from "../types";
import { describe, elementsIn } from "./selector";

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
  const twins = Array.from(el.parentElement?.children ?? []).filter((c) => c.localName === el.localName);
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
  for (const code of copy.querySelectorAll("script, style")) code.remove();
  return copy;
}

// What was typed into other fields can end up in a name, when a label wraps the field.
export function withoutTypedText(name: string, el: Element): string {
  const labels = (el as HTMLInputElement).labels ?? [];
  let clean = name;
  for (const around of [el, ...labels]) {
    for (const field of around.querySelectorAll(TYPED)) {
      const typed = (field as HTMLInputElement).value ?? field.textContent;
      if (typed) clean = clean.replaceAll(typed, "").replace(/\s+/g, " ").trim();
    }
  }
  return el.closest('[contenteditable]:not([contenteditable="false"])') && !el.matches(TYPED) ? "" : clean;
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
    const id = n.id || undefined;
    const role = n.getAttribute("role") || undefined;
    const cls = n.classList[0];
    if (LANDMARKS.has(n.localName) || id || role || cls) {
      path.unshift({ tag: n.localName, ...(id ? { id } : {}), ...(cls ? { cls } : {}), ...(role ? { role } : {}) });
    }
  }
  return path;
}

// The fonts, sizes, colors and spacing a page really uses.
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
    if (!el.textContent?.trim()) continue;
    const cs = getComputedStyle(el);
    const family = cs.fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
    if (family) fontFamilies.add(family);
    fontSizesPx.add(Math.round(Number.parseFloat(cs.fontSize)));
    fontWeights.add(Number(cs.fontWeight));
    textColors.add(cs.color);
    count(cs.color);
    count(cs.backgroundColor);
    for (const value of [cs.marginTop, cs.paddingTop, cs.columnGap]) {
      const n = Number.parseFloat(value);
      if (n > 0) spacings.add(Math.round(n));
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

function isClear(color: string): boolean {
  return parseColor(color)?.alpha === 0;
}
