import { describe, expect, it } from "vitest";
import { areSame, meet, showsAny, without, type Area } from "../entrypoints/lib/area";

const area = (left: number, top: number, right: number, bottom: number): Area => ({ left, top, right, bottom });
const size = (areas: Area[]): number => areas.reduce((n, a) => n + (a.right - a.left) * (a.bottom - a.top), 0);

describe("areas", () => {
  it("share what is in both, and nothing when they only touch", () => {
    expect(meet(area(0, 0, 10, 10), area(5, 5, 20, 20))).toEqual(area(5, 5, 10, 10));
    expect(meet(area(0, 0, 10, 10), area(10, 0, 20, 10))).toBeNull();
  });

  it("without others are what is left, each part once", () => {
    const whole = area(0, 0, 100, 40);
    expect(without(whole, [])).toEqual([whole]);
    expect(without(whole, [area(200, 0, 300, 40)])).toEqual([whole]);
    expect(size(without(whole, [area(40, 10, 60, 30)]))).toBe(4000 - 400);
    // Two that overlap count once, also where they reach outside.
    expect(size(without(whole, [area(-10, -10, 20, 50), area(10, 0, 30, 20)]))).toBe(4000 - 800 - 200);
    expect(without(whole, [area(0, 0, 60, 40), area(50, -5, 200, 45)])).toEqual([]);
  });

  it("show nothing when less than a pixel is left", () => {
    expect(showsAny(without(area(0, 0, 100, 40), [area(0, 0, 100, 39.5)]))).toBe(false);
    expect(showsAny(without(area(0, 0, 100, 40), [area(0, 0, 100, 38)]))).toBe(true);
  });

  it("are the same places when nothing moved by more than a pixel", () => {
    expect(areSame([area(0, 0, 10, 10)], [area(0.6, 0, 10.6, 10)])).toBe(true);
    expect(areSame([area(0, 0, 10, 10)], [area(0, 2, 10, 12)])).toBe(false);
    expect(areSame([area(0, 0, 10, 10)], [])).toBe(false);
  });
});
