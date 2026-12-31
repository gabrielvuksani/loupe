import { clampRgb, converter, differenceEuclidean, formatRgb, parse, type Rgb } from "culori";
import { apcaLc } from "./apca";

const toRgb = converter("rgb");
const toOklch = converter("oklch");
const distance = differenceEuclidean("oklab");

// Any CSS color the browser can report, including alpha and oklch(). Null if unreadable.
export function parseColor(input: string): (Rgb & { alpha: number }) | null {
  const text = input.trim();
  // culori reads hex without its #. In CSS, 700 is a font weight and not a dark red.
  if (/^[\da-f]+$/i.test(text)) return null;
  const color = toRgb(parse(text));
  return color ? { ...clampRgb(color), alpha: color.alpha ?? 1 } : null;
}

// How different two colors look, or null if either is unreadable.
export function colorDistance(a: string, b: string): number | null {
  const x = parseColor(a);
  const y = parseColor(b);
  return x && y ? distance(x, y) : null;
}

function luminance({ r, g, b }: Rgb): number {
  const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

// See-through text takes on some of the color behind it.
function readPair(text: string, background: string): { fg: Rgb; bg: Rgb } | null {
  const fg = parseColor(text);
  const bg = parseColor(background);
  if (!fg || !bg || bg.alpha < 1) return null;
  const mix = (over: number, under: number): number => over * fg.alpha + under * (1 - fg.alpha);
  return { fg: { mode: "rgb", r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b) }, bg };
}

// 1 to 21. Null when a color is unreadable or the background is see-through.
export function contrastRatio(text: string, background: string): number | null {
  const pair = readPair(text, background);
  if (!pair) return null;
  const a = luminance(pair.fg);
  const b = luminance(pair.bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// A second opinion on readability (APCA Lc), shown next to the WCAG ratio.
export function apcaContrast(text: string, background: string): number | null {
  const pair = readPair(text, background);
  return pair ? apcaLc(formatRgb(pair.fg), formatRgb(pair.bg)) : null;
}

// The closest color to `text` that passes on `background`, or null if there is none.
// It moves lighter and darker at the same hue and keeps whichever changes less.
export function nearestPassingColor(text: string, background: string, target: number): string | null {
  const pair = readPair(text, background);
  if (!pair) return null;
  // Every candidate is measured after rounding, as it will be written. axe wants more than the limit.
  const passes = (color: string): boolean => (contrastRatio(color, background) ?? 0) > target;
  const start = toOklch(pair.fg);

  const towards = (end: 0 | 1): string | null => {
    const at = (t: number): string =>
      t === 1
        ? formatRgb({ mode: "rgb", r: end, g: end, b: end })
        : formatRgb(clampRgb(toRgb({ ...start, l: start.l + t * (end - start.l) })));
    if (!passes(at(1))) return null;
    let near = 0;
    let far = 1;
    for (let i = 0; i < 20; i++) {
      const middle = (near + far) / 2;
      if (passes(at(middle))) far = middle;
      else near = middle;
    }
    return at(far);
  };

  const options = [towards(0), towards(1)].filter((c): c is string => c !== null);
  const change = (c: string): number => distance(parse(c)!, pair.fg);
  return options.sort((a, b) => change(a) - change(b))[0] ?? null;
}
