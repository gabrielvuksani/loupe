import { describe, expect, it } from "vitest";
import type { Finding } from "@loupe/engine";
import { addressOf } from "../entrypoints/lib/address";
import { previewOutcome } from "../entrypoints/lib/preview";

const finding = (over: Partial<Finding> = {}): Finding => ({ ruleId: "target-size", title: "", category: "a11y", severity: "high", selector: "#b", message: "", ...over });
const isTried = (selector: string, ruleId: string): boolean => selector === "#b" && ruleId === "target-size";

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
    expect(previewOutcome(applied, after, isTried)).toBe(outcome);
  });
});

describe("addressOf", () => {
  it.each([
    ["https://x.test/a?b=1#part", "https://x.test/a?b=1"],
    ["https://x.test/a", "https://x.test/a"],
    ["https://x.test/#/settings", "https://x.test/#/settings"],
    ["https://x.test/#!/settings#part", "https://x.test/#!/settings#part"],
  ])("%s is %s", (url, address) => expect(addressOf(url)).toBe(address));
});
