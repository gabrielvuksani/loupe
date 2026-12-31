import type { ElementSnapshot, Finding, PageSnapshot } from "./types";
import { colorDistance, parseColor } from "./contrast";
import { pageNote } from "./analyze";

const FONT_TOL = 0.5; // px rounding tolerance
const COLOR_TOL = 0.02; // OKLab distance within which a color counts as on-palette
const SPACING_TOL = 0.5; // px rounding tolerance for spacing

// The project's authored design tokens. Every field is optional, so a partial
// system (just a type scale, or just a palette) grades only what it declares.
export interface DesignSystem {
  fontSizes?: number[]; // px
  colors?: string[]; // any CSS color strings
  spacing?: number[]; // px
  spacingStep?: number; // px. Tailwind v4 has one --spacing value and multiplies it.
  fontFamilies?: string[]; // authored font families (first name of each stack)
}

const GENERIC_FAMILIES = new Set([
  "sans-serif", "serif", "monospace", "system-ui", "ui-sans-serif", "ui-serif",
  "ui-monospace", "ui-rounded", "cursive", "fantasy", "inherit", "initial", "unset",
]);
const normalizeFamily = (f: string): string => f.trim().replace(/^["']|["']$/g, "").toLowerCase();

// 1.4 x 10 is not quite 14 to a computer.
export const hundredths = (n: number): number => Math.round(n * 100) / 100;

function nearest(values: readonly number[], x: number): number {
  return values.reduce((best, v) => (Math.abs(v - x) < Math.abs(best - x) ? v : best), values[0]!);
}

// Compare an element with the project's own tokens. Without tokens it says nothing.
export function systemFindings(snapshot: ElementSnapshot, system: DesignSystem): Finding[] {
  const findings: Finding[] = [];

  const fs = Number.parseFloat(snapshot.styles.fontSize ?? "");
  if (system.fontSizes?.length && Number.isFinite(fs) && fs > 0) {
    const onScale = system.fontSizes.some((t) => Math.abs(t - fs) <= FONT_TOL);
    if (!onScale) {
      const to = nearest(system.fontSizes, fs);
      findings.push({
        ruleId: "system-font-size",
        title: "Font size off your scale",
        category: "note",
        severity: "low",
        selector: snapshot.selector,
        ...(snapshot.label ? { label: snapshot.label } : {}),
        message: `font-size ${hundredths(fs)}px is off your type scale (${system.fontSizes.join(", ")}). Nearest token is ${to}px.`,
        fix: { changes: [{ property: "font-size", from: `${hundredths(fs)}px`, to: `${to}px` }], rationale: "the nearest size on your scale" },
      });
    }
  }

  const color = snapshot.styles.color;
  const alpha = parseColor(color ?? "")?.alpha;
  if (system.colors?.length && color && alpha) {
    let best: { token: string; dist: number } | null = null;
    let known = false;
    for (const token of system.colors) {
      const d = colorDistance(color, token);
      if (d === null) continue;
      // A see-through token is for lines and overlays. It says nothing about text, except about text
      // that is see-through in the same way. It is never a color to change text to.
      if (parseColor(token)!.alpha === 1) best = !best || d < best.dist ? { token, dist: d } : best;
      else if (Math.abs(parseColor(token)!.alpha - alpha) < 0.01 && d <= COLOR_TOL) known = true;
    }
    if (best && best.dist > COLOR_TOL && !known) {
      findings.push({
        ruleId: "system-color",
        title: "Color off your palette",
        category: "note",
        severity: "low",
        selector: snapshot.selector,
        ...(snapshot.label ? { label: snapshot.label } : {}),
        // No change to apply. The nearest color can be the one behind the text, and one note can stand
        // for text on many backgrounds.
        message: `color ${color} is not in your palette. Nearest token is ${best.token}. Before you use it, check that the text can still be read on what is behind it.`,
      });
    }
  }

  return findings;
}

const FONT_NAME = /font|text/i;
const SPACE_NAME = /space|spacing|gap|gutter/i;

// Discover design tokens from a page's CSS custom properties so the design-system
// check works without a config file. Colors are taken from any property whose
// value is a color (the name does not matter); lengths are taken only when the
// name signals a category (font/text -> type scale, space/gap -> spacing), so a
// --radius or --width is never miscategorized. `rootPx` is what 1rem is on that page.
// This also covers Tailwind v4, whose @theme compiles to :root custom properties.
export function tokensFromCss(css: string, rootPx = 16): DesignSystem {
  const colors = new Set<string>();
  const fontSizes = new Set<number>();
  const spacing = new Set<number>();
  let spacingStep: number | undefined;
  const re = /--([\w-]+)\s*:\s*([^;{}]+?)\s*(?:;|\})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const name = m[1]!;
    const value = m[2]!.trim();
    if (parseColor(value)) {
      colors.add(value);
      continue;
    }
    const len = value.match(/^(-?\d*\.?\d+)(px|rem)$/);
    if (!len) continue;
    const px = hundredths(Number(len[1]) * (len[2] === "rem" ? rootPx : 1));
    if (!Number.isFinite(px) || px <= 0) continue;
    if (name === "spacing") spacingStep = px;
    else if (FONT_NAME.test(name)) fontSizes.add(px);
    else if (SPACE_NAME.test(name)) spacing.add(px);
  }
  const sys: DesignSystem = {};
  if (colors.size) sys.colors = [...colors];
  if (fontSizes.size) sys.fontSizes = [...fontSizes];
  if (spacing.size) sys.spacing = [...spacing];
  if (spacingStep) sys.spacingStep = spacingStep;
  return sys;
}

// Union several token sources (e.g. loupe.tokens.json and the page's CSS
// variables) into one system, deduping each category and dropping empties.
export function mergeDesignSystems(...systems: DesignSystem[]): DesignSystem {
  const colors = new Set<string>();
  const fontSizes = new Set<number>();
  const spacing = new Set<number>();
  const fontFamilies = new Set<string>();
  for (const s of systems) {
    for (const c of s.colors ?? []) colors.add(c);
    for (const f of s.fontSizes ?? []) fontSizes.add(f);
    for (const sp of s.spacing ?? []) spacing.add(sp);
    for (const ff of s.fontFamilies ?? []) fontFamilies.add(ff);
  }
  const out: DesignSystem = {};
  const step = systems.find((s) => s.spacingStep)?.spacingStep;
  if (step) out.spacingStep = step;
  if (colors.size) out.colors = [...colors];
  if (fontSizes.size) out.fontSizes = [...fontSizes];
  if (spacing.size) out.spacing = [...spacing];
  if (fontFamilies.size) out.fontFamilies = [...fontFamilies];
  return out;
}

// Page-level companion: grade the page's spacing values against the authored
// spacing scale. This catches what the per-element rules cannot see (padding and
// margin are not in the element snapshot) and complements the universal
// spacing-scale rule, which only knows a 4px grid, not the project's own steps.
export function systemPageFindings(page: PageSnapshot, system: DesignSystem): Finding[] {
  const findings: Finding[] = [];

  const { spacing: scale = [], spacingStep: step } = system;
  if (scale.length || step) {
    // Tailwind's own classes use whole and half steps.
    const onStep = (s: number): boolean => step !== undefined && Math.abs(s - Math.round(s / (step / 2)) * (step / 2)) < 0.02;
    const offScale = [...new Set(page.spacings)]
      .filter((s) => s > 0 && !onStep(s) && !scale.some((t) => Math.abs(t - s) <= SPACING_TOL))
      .sort((a, b) => a - b);
    if (offScale.length) {
      const named = offScale.slice(0, 6).map((s) => `${s}px`).join(", ");
      const yours = [step ? `steps of ${step}px` : "", ...scale].filter(Boolean).join(", ");
      findings.push(
        pageNote("system-spacing", "Spacing off your scale", `Spacing ${named} ${offScale.length === 1 ? "is" : "are"} off your spacing scale (${yours}).`),
      );
    }
  }

  if (system.fontFamilies?.length) {
    const allowed = new Set(system.fontFamilies.map(normalizeFamily));
    const off = [...new Set(page.fontFamilies)].filter(
      (f) => f && !GENERIC_FAMILIES.has(normalizeFamily(f)) && !allowed.has(normalizeFamily(f)),
    );
    if (off.length) {
      findings.push(
        pageNote(
          "system-font-family",
          "Font not in your set",
          `Font ${off.length === 1 ? "family" : "families"} ${off.join(", ")} ${off.length === 1 ? "is" : "are"} not in your authored set (${system.fontFamilies.join(", ")}).`,
        ),
      );
    }
  }

  return findings;
}
