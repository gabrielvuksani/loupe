import { describe, it, expect } from "vitest";
import { boxInCrop, cropRect, isOfWindow } from "../entrypoints/lib/crop";

const img = { width: 1280, height: 800 };

describe("cropRect", () => {
  it("scales the element rect by the device pixel ratio", () => {
    const r = { left: 100, top: 50, width: 40, height: 20 };
    const out = cropRect(r, 2, { width: 4000, height: 4000 }, 0);
    // origin scales by dpr, no padding subtracted at 0 pad
    expect(out.sx).toBe(200);
    expect(out.sy).toBe(100);
    expect(out.sw).toBe(80);
    expect(out.sh).toBe(40);
  });

  it("applies padding scaled by dpr around the element", () => {
    const r = { left: 100, top: 50, width: 40, height: 20 };
    const out = cropRect(r, 2, { width: 4000, height: 4000 }, 6);
    const pad = 6 * 2;
    expect(out.sx).toBe(200 - pad);
    expect(out.sy).toBe(100 - pad);
    expect(out.sw).toBe(80 + pad * 2);
    expect(out.sh).toBe(40 + pad * 2);
  });

  it("never lets sx or sy go negative at the top-left edge", () => {
    const r = { left: 0, top: 0, width: 40, height: 20 };
    const out = cropRect(r, 2, img, 6);
    expect(out.sx).toBe(0);
    expect(out.sy).toBe(0);
    // it ends where the element and its padding end
    expect(out.sw).toBe(40 * 2 + 6 * 2);
    expect(out.sh).toBe(20 * 2 + 6 * 2);
  });

  it("clamps sw and sh to the image bounds from the clamped origin", () => {
    // element near the bottom-right corner; padding would overflow the image
    const r = { left: 630, top: 390, width: 20, height: 10 };
    const out = cropRect(r, 2, img, 6);
    expect(out.sx).toBe(630 * 2 - 12);
    expect(out.sy).toBe(390 * 2 - 12);
    // sw clamped so sx + sw never exceeds img.width
    expect(out.sx + out.sw).toBeLessThanOrEqual(img.width);
    expect(out.sy + out.sh).toBeLessThanOrEqual(img.height);
  });

  it("defaults dpr to 1 behavior when dpr is 1", () => {
    const r = { left: 10, top: 10, width: 100, height: 100 };
    const out = cropRect(r, 1, img, 6);
    expect(out.sx).toBe(4);
    expect(out.sy).toBe(4);
    expect(out.sw).toBe(112);
    expect(out.sh).toBe(112);
  });

  it("cuts at whole pixels and leaves nothing of the element out", () => {
    const out = cropRect({ left: 10.4, top: 20.6, width: 30.3, height: 9.9 }, 1.25, img, 0);
    expect(out).toEqual({ sx: 13, sy: 25, sw: 51 - 13, sh: 39 - 25 });
  });
});

describe("isOfWindow", () => {
  it("knows a picture of the window, also when the browser is zoomed and a part of a pixel is lost", () => {
    expect(isOfWindow({ width: 2560, height: 1600 }, { width: 1280, height: 800 }, 2)).toBe(true);
    expect(isOfWindow({ width: 1280, height: 800 }, { width: 1163, height: 727 }, 1.1)).toBe(true);
    expect(isOfWindow({ width: 1280, height: 800 }, { width: 1280, height: 800 }, 2)).toBe(false);
    expect(isOfWindow({ width: 1280, height: 800 }, { width: 390, height: 844 }, 3)).toBe(false);
  });
});

describe("boxInCrop", () => {
  it.each([1, 1.25, 1.5, 2])("covers the whole box, and at most a part of a pixel more, at %d pixels for one of the page's", (dpr) => {
    const picked = { left: 33.3, top: 41.7, width: 200, height: 90 };
    const crop = cropRect(picked, dpr, { width: 4000, height: 4000 }, 6);
    for (const box of [{ left: 50.2, top: 60.9, right: 120.7, bottom: 80.1 }, { left: 0, top: 41.7, right: 33.3, bottom: 90 }]) {
      const { left, top, width, height } = boxInCrop(box, dpr, crop);
      const [x, y] = [left + crop.sx, top + crop.sy];
      expect([x, y, width, height].every(Number.isInteger)).toBe(true);
      for (const [outer, inner] of [[box.left * dpr, x], [box.top * dpr, y], [x + width, box.right * dpr], [y + height, box.bottom * dpr]] as const) {
        expect(outer - inner).toBeGreaterThanOrEqual(0);
        expect(outer - inner).toBeLessThan(1);
      }
    }
  });
});
