import { describe, expect, it } from "vitest";
import type { Finding } from "@loupe/engine";
import { previewOutcome } from "../entrypoints/lib/preview";

const finding = (over: Partial<Finding> = {}): Finding => ({ ruleId: "target-size", title: "", category: "a11y", severity: "high", selector: "#b", message: "", ...over });
// What became of the one fix that was tried: is it still among the failures, and could it be judged at all?
const tried = { fails: (f: Finding): boolean => f.selector === "#b" && f.ruleId === "target-size", judged: true };

describe("what came of a preview", () => {
  it.each([
    ["fixed", "nothing is left", ["applied"], { score: 100, findings: [] }],
    ["fixed", "only a note is left on it", ["applied"], { score: 100, findings: [finding({ category: "note" })] }],
    ["fixed", "something else is wrong", ["applied"], { score: 88, findings: [finding({ ruleId: "axe:button-name" }), finding({ selector: "#c" })] }],
    ["still failing", "the same failure is still there", ["applied"], { score: 88, findings: [finding()] }],
    ["not checked", "the check did not run", ["applied"], { score: null, findings: [] }],
    ["no effect", "no change did anything", ["no effect", "no effect"], { score: 100, findings: [] }],
    ["not found", "the element is gone", ["not found"], { score: 100, findings: [] }],
  ] as const)("%s, when %s", (outcome, _why, applied, after) => {
    expect(previewOutcome(applied, after, tried)).toBe(outcome);
  });

  it("is not called fixed when the check could not decide about it, also when others were", () => {
    expect(previewOutcome(["applied", "applied"], { score: 100, findings: [] }, { ...tried, judged: false })).toBe("not checked");
    expect(previewOutcome(["applied"], { score: 88, findings: [finding()] }, { ...tried, judged: false })).toBe("still failing");
    expect(previewOutcome(["applied", "not found"], { score: 100, findings: [] }, { ...tried, judged: false })).toBe("not checked");
  });
});
