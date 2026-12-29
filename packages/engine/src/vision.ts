import type { Finding } from "./types";
import { parseColor } from "./contrast";
import { pageNote } from "./analyze";
import { converter } from "culori";

const toOklab = converter("oklab");

// The four color-vision deficiencies loupe can simulate. The dichromacies
// (no L / no M / no S cones) are where hue confusion happens; achromatopsia is
// total color loss, offered for the overlay.
export type CvdType = "protanopia" | "deuteranopia" | "tritanopia" | "achromatopsia";

// Row-major 3x3 simulation matrices, the de-facto web set (Machado / Viénot,
// as used by the common SVG colorblind filters). They are applied in gamma
// sRGB space, matching an SVG feColorMatrix with color-interpolation-filters
// set to sRGB. This is the single source of truth for both the detector below
// and the overlay the user toggles, so what loupe flags is exactly what the
// overlay shows.
export const CVD_MATRICES: Record<CvdType, readonly number[]> = {
  protanopia: [0.567, 0.433, 0.0, 0.558, 0.442, 0.0, 0.0, 0.242, 0.758],
  deuteranopia: [0.625, 0.375, 0.0, 0.7, 0.3, 0.0, 0.0, 0.3, 0.7],
  tritanopia: [0.95, 0.05, 0.0, 0.0, 0.433, 0.567, 0.0, 0.475, 0.525],
  achromatopsia: [0.299, 0.587, 0.114, 0.299, 0.587, 0.114, 0.299, 0.587, 0.114],
};

// Apply a deficiency matrix to an sRGB triplet (0-255), returning sRGB (0-255).
export function simulateCvd(
  [r, g, b]: readonly [number, number, number],
  type: CvdType,
): [number, number, number] {
  const m = CVD_MATRICES[type];
  const clamp = (n: number): number => Math.max(0, Math.min(255, n));
  return [
    clamp(m[0]! * r + m[1]! * g + m[2]! * b),
    clamp(m[3]! * r + m[4]! * g + m[5]! * b),
    clamp(m[6]! * r + m[7]! * g + m[8]! * b),
  ];
}

// The 20-value feColorMatrix string (4 rows of R G B A O) for the SVG overlay,
// derived from the same 3x3 so the simulation in the browser matches the engine.
export function svgColorMatrix(type: CvdType): string {
  const m = CVD_MATRICES[type];
  return [
    m[0], m[1], m[2], 0, 0,
    m[3], m[4], m[5], 0, 0,
    m[6], m[7], m[8], 0, 0,
    0, 0, 0, 1, 0,
  ].join(" ");
}

// Gating thresholds in OKLab distance, grounded in measured simulation deltas:
// safe pairs (blue/orange) barely move (worst ~0.29, ratio ~0.95) while genuine
// red/green traps collapse hard (worst ~0.14-0.20, ratio ~0.45-0.57).
const ACCENT_CHROMA = 0.05; // both colors must be saturated, not neutral grey
const DISTINCT = 0.15; // clearly different to normal vision (skip near-shades)
const CONFUSE = 0.22; // after simulation, perceptually close enough to confuse
const COLLAPSE_RATIO = 0.65; // and the separation shrank by at least a third
const LIGHTNESS_CUE = 0.15; // this far apart in brightness, no one needs the hue

const DICHROMACIES: readonly CvdType[] = ["protanopia", "deuteranopia", "tritanopia"];
const AXIS: Record<string, string> = {
  protanopia: "red-green",
  deuteranopia: "red-green",
  tritanopia: "blue-yellow",
};

interface Lab {
  l: number;
  a: number;
  b: number;
  chroma: number;
}

function toLab([r, g, b]: [number, number, number]): Lab {
  const o = toOklab({ mode: "rgb", r: r / 255, g: g / 255, b: b / 255 });
  return { l: o.l, a: o.a, b: o.b, chroma: Math.hypot(o.a, o.b) };
}

function labDistance(a: Lab, b: Lab): number {
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
}

// color-vision: two colors told apart by hue alone that look nearly the same to a
// color-blind person. It is a note, because loupe cannot know whether the difference
// between them means anything on this page.
export function colorVisionFindings(colors: readonly string[]): Finding[] {
  const parsed = colors
    .map((raw) => {
      const color = parseColor(raw);
      if (!color) return null;
      const rgb: [number, number, number] = [color.r * 255, color.g * 255, color.b * 255];
      return { raw, rgb, lab: toLab(rgb) };
    })
    .filter((x): x is { raw: string; rgb: [number, number, number]; lab: Lab } => x !== null)
    .filter((x) => x.lab.chroma > ACCENT_CHROMA);

  const findings: Finding[] = [];
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i]!;
      const b = parsed[j]!;
      const normal = labDistance(a.lab, b.lab);
      if (normal < DISTINCT) continue; // already similar to normal vision
      if (Math.abs(a.lab.l - b.lab.l) > LIGHTNESS_CUE) continue;

      let worst: { type: CvdType; dist: number } | null = null;
      for (const type of DICHROMACIES) {
        const d = labDistance(toLab(simulateCvd(a.rgb, type)), toLab(simulateCvd(b.rgb, type)));
        if (!worst || d < worst.dist) worst = { type, dist: d };
      }
      if (!worst) continue;
      if (worst.dist < CONFUSE && worst.dist < normal * COLLAPSE_RATIO) {
        findings.push(
          pageNote(
            "color-vision",
            "Colors that can look alike",
            `${a.raw} and ${b.raw} look nearly the same with ${AXIS[worst.type]} color blindness (${worst.type}). If the difference carries meaning, add an icon, a label or a change in brightness.`,
          ),
        );
      }
    }
  }
  return findings;
}
