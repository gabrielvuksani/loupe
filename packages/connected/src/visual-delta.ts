import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

export interface VisualDelta {
  changedPixels: number;
  ratio: number;
}

// How many pixels differ between two pictures. Pictures of different sizes count as fully different.
export function visualDelta(beforePng: Buffer, afterPng: Buffer): VisualDelta {
  const a = PNG.sync.read(beforePng);
  const b = PNG.sync.read(afterPng);
  if (a.width !== b.width || a.height !== b.height) {
    return { changedPixels: Math.max(a.width * a.height, b.width * b.height), ratio: 1 };
  }
  const changedPixels = pixelmatch(a.data, b.data, undefined, a.width, a.height, { threshold: 0.1 });
  return { changedPixels, ratio: changedPixels / (a.width * a.height) };
}
