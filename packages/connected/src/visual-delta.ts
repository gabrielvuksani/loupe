import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export interface VisualDelta {
  changedPixels: number;
}

// A part of a picture. What is outside the picture does not count.
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// How many pixels differ between two pictures, or in one part of them. Pictures of different sizes
// count as fully different.
export function visualDelta(beforePng: Buffer, afterPng: Buffer, area?: Area): VisualDelta {
  const a = PNG.sync.read(beforePng);
  const b = PNG.sync.read(afterPng);
  if (a.width !== b.width || a.height !== b.height) {
    return { changedPixels: Math.max(a.width * a.height, b.width * b.height) };
  }
  const within = (n: number, most: number): number => Math.min(most, Math.max(0, n));
  const left = within(Math.floor(area?.left ?? 0), a.width);
  const top = within(Math.floor(area?.top ?? 0), a.height);
  const width = within(Math.ceil(area?.right ?? a.width), a.width) - left;
  const height = within(Math.ceil(area?.bottom ?? a.height), a.height) - top;
  if (width <= 0 || height <= 0) return { changedPixels: 0 };
  const [before, after] = [a, b].map((png) => {
    const part = new PNG({ width, height });
    PNG.bitblt(png, part, left, top, width, height, 0, 0);
    return part;
  });
  return { changedPixels: pixelmatch(before!.data, after!.data, undefined, width, height, { threshold: 0.1 }) };
}
