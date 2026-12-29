import { apcaContrast, contrastRatio, nearestPassingColor } from "./contrast";
import type { ElementSnapshot, ElementStyles, Finding, Problem, Severity, StyleChange } from "./types";

export const MIN_TARGET_PX = 24; // WCAG 2.2 AA, 2.5.8
export const EASY_TARGET_PX = 44; // WCAG 2.2 AAA, 2.5.5
const MAX_LINE_CHARS = 75;
const GLYPH_WIDTH = 0.5; // An average letter is about half as wide as the font size.
const TARGET_TAGS = new Set(["button", "a", "input", "select", "textarea", "summary"]);
const REAL_TAG: Record<string, string> = { button: "<button>", link: "<a href>" };
const VAGUE_LINKS = new Set(["click here", "here", "read more", "learn more", "more", "details", "this link", "link", "click", "see more"]);

export interface ContrastReading {
  foreground: string; // as seen, after any transparency
  background: string; // as seen
  ratio: number;
  needed: number;
  color: string; // the element's own color value
  canFix: boolean; // false when a new text color would not settle it
}

export function contrastFailure(r: ContrastReading): Problem {
  const lc = apcaContrast(r.foreground, r.background);
  const to = r.canFix ? nearestPassingColor(r.foreground, r.background, r.needed) : null;
  return {
    ruleId: "contrast",
    title: "Low text contrast",
    category: "a11y",
    severity: r.ratio < 3 ? "high" : "medium",
    message: `Text contrast is ${r.ratio.toFixed(2)}:1. WCAG AA needs ${r.needed}:1${lc === null ? "" : ` (APCA Lc ${lc})`}.`,
    ...(to
      ? { fix: { changes: [{ property: "color", from: r.color, to }], rationale: `the closest color that passes ${r.needed}:1 on this background` } }
      : {}),
  };
}

// A control the page scales up or down does not end up at the size its styles ask for, so then
// there is no exact size to offer.
export function targetFailure({ width, height, inline, scaled = false }: { width: number; height: number; inline: boolean; scaled?: boolean }): Problem {
  const changes: StyleChange[] = [];
  if (inline) changes.push({ property: "display", from: "inline", to: "inline-block" });
  if (width < MIN_TARGET_PX) changes.push({ property: "min-width", from: px(width), to: px(MIN_TARGET_PX) });
  if (height < MIN_TARGET_PX) changes.push({ property: "min-height", from: px(height), to: px(MIN_TARGET_PX) });
  return {
    ruleId: "target-size",
    title: "Target too small",
    category: "a11y",
    severity: "high",
    message: `This control is ${size(width, height)} and too close to others. WCAG AA needs ${MIN_TARGET_PX} x ${MIN_TARGET_PX}px, or clear space around it.`,
    ...(!scaled && changes.some((c) => c.property.startsWith("min-"))
      ? { fix: { changes, rationale: `the smallest size that passes, ${MIN_TARGET_PX} x ${MIN_TARGET_PX}px` } }
      : {}),
  };
}

// Things worth a look that only a person can call right or wrong.
export function elementNotes(el: ElementSnapshot): Problem[] {
  const notes: Problem[] = [];
  const note = (ruleId: string, title: string, message: string): void => {
    notes.push({ ruleId, title, category: "note", severity: "low", message });
  };

  if (el.box && TARGET_TAGS.has(el.tag) && !el.inline && !el.browserSized) {
    const { width, height } = el.box;
    if (Math.min(width, height) < EASY_TARGET_PX) {
      note("target-size", "Small target", `This control is ${size(width, height)}. ${EASY_TARGET_PX} x ${EASY_TARGET_PX}px is easier to tap.`);
    }
  }

  if (el.tabIndex !== undefined && el.tabIndex > 0) {
    note("tabindex-order", "Manual tab order", `tabindex="${el.tabIndex}" moves this ahead of the rest of the page for keyboard users. Use tabindex="0" unless that is what you want.`);
  }

  const realTag = REAL_TAG[el.a11y?.role ?? ""];
  if (realTag && (el.tag === "div" || el.tag === "span")) {
    note("semantic-tag", `Not a real ${el.a11y!.role}`, `This <${el.tag}> acts as a ${el.a11y!.role}. A real ${realTag} handles the keyboard and focus for you.`);
  }

  const linkName = el.a11y?.role === "link" ? el.a11y.name.trim() : "";
  if (VAGUE_LINKS.has(linkName.toLowerCase())) {
    note("link-text", "Vague link text", `"${linkName}" does not say where the link goes. That is fine if the text around it does.`);
  }

  const chars = el.ownTextLength ?? el.text?.length ?? 0;
  const fontPx = Number.parseFloat(el.styles.fontSize ?? "");
  if (el.box && fontPx > 0) {
    const perLine = Math.min(chars, el.box.width / (fontPx * GLYPH_WIDTH));
    if (perLine > MAX_LINE_CHARS) {
      note("line-length", "Long lines", `Lines run to about ${Math.round(perLine)} characters. 45 to ${MAX_LINE_CHARS} is easier to read.`);
    }
  }
  return notes;
}

// For a snapshot written by hand, with no page to look at: contrast from its two colors, plus notes.
export function analyzeElement(el: ElementSnapshot): Finding[] {
  const { color, backgroundColor } = el.styles;
  const problems = elementNotes(el);
  const ratio = el.text && color && backgroundColor ? contrastRatio(color, backgroundColor) : null;
  const needed = isLargeText(el.styles) ? 3 : 4.5;
  if (ratio !== null && ratio < needed) {
    problems.unshift(contrastFailure({ foreground: color!, background: backgroundColor!, ratio, needed, color: color!, canFix: true }));
  }
  return problems.map((p) => at(el, p));
}

// A note is for a person to judge. Everything else is wrong.
export const isFailure = (f: Finding): boolean => f.category !== "note";

export function at(place: { selector: string; label?: string }, problem: Problem): Finding {
  return { ...problem, selector: place.selector, ...(place.label ? { label: place.label } : {}) };
}

// A note about the page as a whole.
export function pageNote(ruleId: string, title: string, message: string, severity: Severity = "low"): Finding {
  return { ruleId, title, category: "note", severity, selector: ":root", label: "Whole page", message };
}

// WCAG "large text": 24px, or 18.66px when bold.
function isLargeText(styles: ElementStyles): boolean {
  const fontPx = Number.parseFloat(styles.fontSize ?? "");
  return fontPx >= 24 || (fontPx >= 18.66 && Number(styles.fontWeight) >= 700);
}

const px = (n: number): string => `${Math.round(n)}px`;
const size = (w: number, h: number): string => `${Math.round(w)} x ${Math.round(h)}px`;
