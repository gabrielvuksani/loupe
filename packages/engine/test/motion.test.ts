import { describe, it, expect } from "vitest";
import { reducedMotionFindings } from "../src/motion";

describe("reducedMotionFindings", () => {
  it("reports each animation that keeps running, by name", () => {
    const findings = reducedMotionFindings([{ selector: "#s", label: "div.spinner", name: "spin" }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: "reduced-motion", selector: "#s" });
    expect(findings[0]!.message).toMatch(/spin/);
    expect(reducedMotionFindings([])).toEqual([]);
  });
});
