import { expect, it } from "vitest";
import { readAudit } from "../src/read-audit";

const finding = { ruleId: "contrast", title: "Low text contrast", category: "a11y", severity: "high", selector: "p", label: "p", message: "1.9:1", fix: { changes: [{ property: "color", from: "#aaa", to: "#555" }], rationale: "passes" } };
const audit = { findings: [finding], score: 88, checked: 4, notChecked: ["1 embedded frame."] };

it("passes on a real report unchanged, and nothing that is not part of one", () => {
  expect(readAudit(audit)).toEqual(audit);
  expect(readAudit({ ...audit, score: null, extra: 1, findings: [{ ...finding, extra: "<iframe>" }] })).toEqual({ ...audit, score: null });
});

it.each([
  ["a severity it does not know", { ...audit, findings: [{ ...finding, severity: "<iframe src=/phish>" }] }],
  ["a category it does not know", { ...audit, findings: [{ ...finding, category: "x" }] }],
  ["a score that is not a number", { ...audit, score: "<b>100</b>" }],
  ["a count that is not a number", { ...audit, checked: "4" }],
  ["a rule that is not text", { ...audit, findings: [{ ...finding, ruleId: {} }] }],
  ["nothing at all", undefined],
])("refuses %s", (_name, report) => {
  expect(() => readAudit(report)).toThrow(/could not read the result/);
});
