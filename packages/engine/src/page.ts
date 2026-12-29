import { pageNote } from "./analyze";
import type { Finding, PageSnapshot } from "./types";
import { converter } from "culori";
import { colorVisionFindings } from "./vision";

const toOklch = converter("oklch");
// Two sizes within ~8% are near-duplicates (15px and 16px), almost always an
// accident rather than a deliberate step. A real scale (1.125, 1.2, 1.25) is left
// alone.
const MIN_SCALE_RATIO = 1.08;
const MAX_FONT_FAMILIES = 2;
const MAX_FONT_WEIGHTS = 3;
const SPACING_GRID = 4; // Refactoring UI: spacing lives on a consistent scale.
const MIN_SPACING_SAMPLES = 6;
const MAX_TEXT_COLORS = 8; // Refactoring UI: a few greys plus an accent, not a sprawl.
const ACCENT_CHROMA = 0.05; // OKLCH chroma above which a color reads as a saturated accent.
const HUE_BUCKET = 30; // hues within one bucket are the same accent family.
const MAX_ACCENT_HUES = 3;
const HEAVY_USE = 5; // a saturated hue used this often should carry a shade range.

// Page-wide design notes: bounded variety and a sane type scale.
export function analyzePage(snapshot: PageSnapshot): Finding[] {
  const findings: Finding[] = [];

  const families = distinct(snapshot.fontFamilies);
  if (families.length > MAX_FONT_FAMILIES) {
    findings.push(pageNote("font-variety", "Many font families", `${families.length} font families in use. Limit to ${MAX_FONT_FAMILIES} for a coherent system.`, "medium"));
  }

  const weights = distinct(snapshot.fontWeights);
  if (weights.length > MAX_FONT_WEIGHTS) {
    findings.push(pageNote("font-weights", "Many font weights", `${weights.length} font weights in use. Keep it to ${MAX_FONT_WEIGHTS}.`));
  }

  // color-count: too many text colors reads as an unplanned palette.
  const colors = distinct(snapshot.textColors);
  if (colors.length > MAX_TEXT_COLORS) {
    findings.push(pageNote("color-count", "Many text colors", `${colors.length} distinct text colors in use. Keep to ${MAX_TEXT_COLORS} or fewer: a few greys plus an accent.`));
  }

  // type-scale: neighboring sizes this close read as the same size.
  const sizes = distinct(snapshot.fontSizesPx.map(Math.round)).sort((a, b) => a - b);
  for (let i = 1; i < sizes.length; i++) {
    const lo = sizes[i - 1]!;
    const hi = sizes[i]!;
    if (lo > 0 && hi / lo < MIN_SCALE_RATIO) {
      findings.push(pageNote("type-scale", "Near-duplicate font sizes", `Font sizes ${lo}px and ${hi}px are nearly identical (${Math.round((hi / lo - 1) * 100)}% apart). Pick one.`));
    }
  }

  // spacing-scale: arbitrary spacing values signal no underlying grid.
  const spacings = distinct(snapshot.spacings.map(Math.round));
  if (spacings.length >= MIN_SPACING_SAMPLES) {
    const offGrid = spacings.filter((s) => s % SPACING_GRID !== 0).length;
    if (offGrid / spacings.length > 0.5) {
      findings.push(pageNote("spacing-scale", "Uneven spacing", `${offGrid} of ${spacings.length} spacing values are off a ${SPACING_GRID}px grid. Snap spacing to a consistent scale.`));
    }
  }

  // accent-spread: many competing saturated hues fight for attention. Count distinct saturated hue
  // families and ignore neutrals (low chroma).
  const palette = distinct(snapshot.colorUsage?.map((c) => c.color) ?? snapshot.textColors);
  const accentHues = new Set<number>();
  for (const c of palette) {
    const ok = toOklch(c);
    if (ok && (ok.c ?? 0) > ACCENT_CHROMA && ok.h !== undefined) {
      accentHues.add(Math.round(ok.h / HUE_BUCKET));
    }
  }
  if (accentHues.size > MAX_ACCENT_HUES) {
    findings.push(pageNote("accent-spread", "Many accent colors", `${accentHues.size} competing saturated accent colors. Limit accents to one or two and lean on neutrals.`));
  }

  // color-vision: saturated pairs that a sighted viewer separates by hue alone
  // but a color-blind viewer cannot. Reuses the same palette as accent-spread.
  findings.push(...colorVisionFindings(palette));

  // shades-per-color: a heavily reused accent flattened to one shade. Refactoring
  // UI: a real palette gives each color a range of shades.
  if (snapshot.colorUsage) {
    const families = new Map<number, { count: number; shades: Set<number> }>();
    for (const { color, count } of snapshot.colorUsage) {
      const ok = toOklch(color);
      if (!ok || (ok.c ?? 0) <= ACCENT_CHROMA || ok.h === undefined) continue;
      const bucket = Math.round(ok.h / HUE_BUCKET);
      const fam = families.get(bucket) ?? { count: 0, shades: new Set<number>() };
      fam.count += count;
      fam.shades.add(Math.round((ok.l ?? 0) * 100));
      families.set(bucket, fam);
    }
    for (const fam of families.values()) {
      if (fam.count >= HEAVY_USE && fam.shades.size === 1) {
        findings.push(pageNote("shades-per-color", "One flat accent shade", `A saturated accent is reused ${fam.count} times at a single flat shade. Give it a range of shades.`));
        break;
      }
    }
  }

  return findings;
}

function distinct<T>(xs: readonly T[]): T[] {
  return [...new Set(xs)];
}
