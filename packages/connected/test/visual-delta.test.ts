import { describe, it, expect } from "vitest";
import { PNG } from "pngjs";
import { visualDelta } from "../src/visual-delta";

// Build a solid-color PNG buffer of the given size.
function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    png.data[o] = rgb[0];
    png.data[o + 1] = rgb[1];
    png.data[o + 2] = rgb[2];
    png.data[o + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe("visualDelta", () => {
  it("counts the pixels that differ", () => {
    const white = solidPng(10, 10, [255, 255, 255]);
    expect(visualDelta(white, solidPng(10, 10, [255, 255, 255]))).toEqual({ changedPixels: 0 });
    expect(visualDelta(white, solidPng(10, 10, [0, 0, 0]))).toEqual({ changedPixels: 100 });
  });

  it("counts in one part of the picture, and nothing outside it", () => {
    const [white, black] = [solidPng(10, 10, [255, 255, 255]), solidPng(10, 10, [0, 0, 0])];
    expect(visualDelta(white, black, { left: 2.4, top: 2, right: 5, bottom: 20 })).toEqual({ changedPixels: 24 });
    expect(visualDelta(white, black, { left: -50, top: 0, right: -10, bottom: 10 })).toEqual({ changedPixels: 0 });
  });

  it("counts every pixel when the sizes differ", () => {
    expect(visualDelta(solidPng(10, 10, [255, 255, 255]), solidPng(20, 20, [255, 255, 255]))).toEqual({ changedPixels: 400 });
  });
});
