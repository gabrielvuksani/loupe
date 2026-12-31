import { describe, it, expect } from "vitest";
import { focusFindings } from "../src/focus";

describe("focusFindings", () => {
  it("flags only controls that look the same with and without keyboard focus", () => {
    const findings = focusFindings([
      { selector: "#plain", label: "button#plain", changed: false },
      { selector: "#ring", label: "button#ring", changed: true },
    ]);
    expect(findings.map((f) => f.selector)).toEqual(["#plain"]);
    expect(findings[0]).toMatchObject({ ruleId: "focus-visible", category: "a11y" });
  });
});
