import { describe, it, expect } from "vitest";
import { converter } from "culori";
import { contrastRatio, nearestPassingColor, apcaContrast } from "../src/contrast";

const toOklch = converter("oklch");
const hueDiff = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

describe("contrastRatio", () => {
  it("measures black on white as 21:1", () => {
    expect(contrastRatio("rgb(0, 0, 0)", "rgb(255, 255, 255)")).toBeCloseTo(21, 5);
  });

  it("reads oklch and color(srgb) values, not only rgb and hex", () => {
    expect(contrastRatio("oklch(0 0 0)", "oklch(1 0 0)")).toBeCloseTo(21, 1);
    expect(contrastRatio("color(srgb 0 0 0)", "#fff")).toBeCloseTo(21, 5);
  });

  it("mixes see-through text with the background before measuring", () => {
    // 20% black on white looks like rgb(204, 204, 204), about 1.6:1. Not 21:1.
    expect(contrastRatio("rgba(0, 0, 0, 0.2)", "rgb(255, 255, 255)")).toBeCloseTo(1.61, 1);
  });

  it("gives no answer when the background is see-through or unreadable", () => {
    expect(contrastRatio("rgb(255, 255, 255)", "rgba(255, 255, 255, 0.08)")).toBeNull();
    expect(contrastRatio("not-a-color", "rgb(255, 255, 255)")).toBeNull();
  });
});

describe("nearestPassingColor", () => {
  it("returns only colors that pass, for every background and text grey, at both limits", () => {
    const levels = Array.from({ length: 18 }, (_, i) => i * 15);
    const failures: string[] = [];
    for (const target of [3, 4.5]) {
      for (const text of ["#ffffff", "#888888", "#000000", "#3b82f6", "#facc15"]) {
        for (const r of levels) {
          for (const g of levels) {
            for (const b of [0, 90, 180, 255]) {
              const bg = `rgb(${r}, ${g}, ${b})`;
              if (contrastRatio(text, bg)! > target) continue;
              const fixed = nearestPassingColor(text, bg, target);
              // Black or white always reaches 4.5:1 on any solid color, so a fix always exists.
              if (!fixed || contrastRatio(fixed, bg)! <= target) failures.push(`${text} on ${bg} -> ${fixed}`);
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("darkens white text on a mid-tone green button instead of returning white again", () => {
    const fixed = nearestPassingColor("rgb(255, 255, 255)", "rgb(34, 197, 94)", 4.5);
    expect(contrastRatio(fixed!, "rgb(34, 197, 94)")!).toBeGreaterThan(4.5);
  });

  it("returns nothing when no color can reach the target", () => {
    expect(nearestPassingColor("rgb(136, 136, 136)", "rgb(128, 128, 128)", 7)).toBeNull();
  });

  it("keeps the hue: a blue stays blue", () => {
    const fixed = nearestPassingColor("rgb(120, 170, 255)", "rgb(255, 255, 255)", 4.5);
    expect(hueDiff(toOklch("rgb(120, 170, 255)")!.h!, toOklch(fixed!)!.h!)).toBeLessThan(12);
  });

  it("goes to whichever side is closer", () => {
    // Light grey text on a dark card only needs to get a little lighter.
    const fixed = nearestPassingColor("rgb(110, 110, 110)", "rgb(20, 20, 20)", 4.5);
    expect(toOklch(fixed!)!.l).toBeGreaterThan(toOklch("rgb(110, 110, 110)")!.l);
  });
});

describe("apcaContrast", () => {
  it("is near its maximum for black on white and null for an unreadable color", () => {
    expect(apcaContrast("rgb(0, 0, 0)", "rgb(255, 255, 255)")!).toBeGreaterThan(90);
    expect(apcaContrast("not-a-color", "rgb(255,255,255)")).toBeNull();
  });
});
