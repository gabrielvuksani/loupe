import { describe, it, expect } from "vitest";
import { scoreFindings } from "../src/score";
import type { Finding, FindingCategory, Severity } from "../src/types";

const f = (ruleId: string, selector = "#a", severity: Severity = "high", category: FindingCategory = "a11y"): Finding => ({
  ruleId,
  title: ruleId,
  category,
  severity,
  selector,
  message: "m",
});
const many = (ruleId: string, n: number): Finding[] => Array.from({ length: n }, (_, i) => f(ruleId, `#n${i}`));

describe("scoreFindings", () => {
  it("is 100 with nothing wrong", () => {
    expect(scoreFindings([])).toBe(100);
  });

  it("ignores everything that is not an accessibility failure", () => {
    expect(
      scoreFindings([f("line-length", "#a", "low", "note"), f("cross-browser", "#a", "medium", "cross-browser"), f("responsive-overflow", "#a", "high", "responsive")]),
    ).toBe(100);
  });

  it("takes off more for a more serious failure", () => {
    expect(scoreFindings([f("x", "#a", "low")])).toBe(97);
    expect(scoreFindings([f("x", "#a", "medium")])).toBe(93);
    expect(scoreFindings([f("x", "#a", "high")])).toBe(88);
  });

  it("counts the same problem on the same element once", () => {
    expect(scoreFindings([f("contrast"), f("contrast")])).toBe(scoreFindings([f("contrast")]));
  });

  it("still moves on a large site: 300 contrast failures do not hit 0, and fixing another rule raises the score", () => {
    const site = [...many("contrast", 300), ...many("axe:image-alt", 40), f("axe:label")];
    expect(scoreFindings(site)).toBeGreaterThan(0);
    expect(scoreFindings(site.filter((x) => x.ruleId !== "axe:label"))).toBeGreaterThan(scoreFindings(site));
  });

  it("goes up when some of the places are fixed", () => {
    expect(scoreFindings(many("contrast", 5))).toBeGreaterThan(scoreFindings(many("contrast", 12)));
  });
});
