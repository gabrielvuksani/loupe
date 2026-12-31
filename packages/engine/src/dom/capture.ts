import type { ElementSnapshot, PageSnapshot } from "../types";
import { hundredths } from "../system";
import { describe } from "./place";
import { childrenOf, elementsIn, idOf, isClear, isSeen, letterColor, own, showsText } from "./selector";

const LANDMARKS = new Set(["header", "nav", "main", "footer", "aside", "section", "article", "form", "ul", "ol", "table"]);

// What loupe itself says about an element: where it is, how large, and in which styles.
export function captureElement(el: Element, typed: readonly string[]): ElementSnapshot {
  const cs = getComputedStyle(el);
  const { localName, parentElement } = own(el);
  const rect = own(el).getBoundingClientRect();
  const twins = (parentElement ? childrenOf(parentElement) : []).filter((c) => own(c).localName === localName);
  const snapshot: ElementSnapshot = {
    ...describe(el, typed),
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
  };
  if (!isClear(cs.backgroundColor)) snapshot.styles.backgroundColor = cs.backgroundColor;
  if (twins.length > 1) snapshot.nth = { index: twins.indexOf(el) + 1, total: twins.length };
  return snapshot;
}

// The nearest ancestors worth naming: landmarks, and anything with an id, role or class.
export function ancestorsOf(el: Element): NonNullable<ElementSnapshot["ancestors"]> {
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
