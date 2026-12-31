import { describe, it, expect } from "vitest";
import { analyzeElement, contrastFailure, elementNotes, targetFailure } from "../src/analyze";
import { contrastRatio } from "../src/contrast";
import type { ElementSnapshot } from "../src/types";

const el = (over: Partial<ElementSnapshot>): ElementSnapshot => ({ selector: "#x", tag: "button", styles: {}, ...over });
const rules = (s: ElementSnapshot): string[] => elementNotes(s).map((f) => f.ruleId);

describe("contrastFailure: what axe found, turned into a finding", () => {
  const seen = { foreground: "#ffffff", background: "#22c55e", ratio: 2.28, needed: 4.5 };

  it("says both numbers and offers a color that passes on that background", () => {
    const f = contrastFailure({ ...seen, color: "rgb(255, 255, 255)", canFix: true });
    expect(f.category).toBe("a11y");
    expect(f.message).toMatch(/2\.28:1.*4\.5:1/);
    const change = f.fix!.changes[0]!;
    expect(change).toMatchObject({ property: "color", from: "rgb(255, 255, 255)" });
    expect(contrastRatio(change.to, "#22c55e")!).toBeGreaterThan(4.5);
  });

  it("offers no fix when changing the text color would not settle it", () => {
    expect(contrastFailure({ ...seen, color: "rgb(255, 255, 255)", canFix: false }).fix).toBeUndefined();
  });

  it("is more serious below 3:1", () => {
    expect(contrastFailure({ ...seen, color: "#fff", canFix: true }).severity).toBe("high");
    expect(contrastFailure({ ...seen, ratio: 3.4, color: "#fff", canFix: true }).severity).toBe("medium");
  });
});

describe("targetFailure: a target under 24px", () => {
  const changes = (width: number, height: number, inline = false) =>
    targetFailure({ width, height, inline }).fix!.changes.map((c) => `${c.property}: ${c.to}`);

  it("grows both sides when both are too small", () => {
    expect(changes(18, 20)).toEqual(["min-width: 24px", "min-height: 24px"]);
  });

  it("grows only the side that is too small", () => {
    expect(changes(90, 18)).toEqual(["min-height: 24px"]);
    expect(changes(18, 40)).toEqual(["min-width: 24px"]);
  });

  it("offers no size for a control the page scales, because it would not end up that size", () => {
    expect(targetFailure({ width: 12, height: 14, inline: false, scaled: true }).fix).toBeUndefined();
  });

  it("makes an inline link a box first, because inline elements ignore a minimum size", () => {
    expect(changes(90, 18, true)).toEqual(["display: inline-block", "min-height: 24px"]);
  });
});

describe("elementNotes: things a person has to judge", () => {
  it("never files a note as an accessibility failure", () => {
    const everything = [
      el({ box: { width: 30, height: 30 } }),
      el({ tabIndex: 3 }),
      el({ tag: "div", a11y: { role: "button", name: "Save" } }),
      el({ tag: "a", a11y: { role: "link", name: "Read more" } }),
      el({ tag: "p", styles: { fontSize: "16px" }, ownTextLength: 400, box: { width: 1100, height: 80 } }),
    ].flatMap(elementNotes);
    expect(everything.map((f) => f.ruleId)).toEqual(["target-size", "tabindex-order", "semantic-tag", "link-text", "line-length"]);
    expect(everything.every((f) => f.category === "note")).toBe(true);
  });

  it("notes a 32px button and leaves a 44px one alone", () => {
    expect(rules(el({ box: { width: 90, height: 32 } }))).toEqual(["target-size"]);
    expect(rules(el({ box: { width: 90, height: 44 } }))).toEqual([]);
  });

  it("leaves inline links and controls at the browser's own size alone", () => {
    expect(rules(el({ tag: "a", inline: true, box: { width: 80, height: 18 } }))).toEqual([]);
    expect(rules(el({ tag: "input", browserSized: true, box: { width: 13, height: 13 } }))).toEqual([]);
  });

  it("notes a positive tabindex but not 0 or -1", () => {
    expect(rules(el({ tabIndex: 3 }))).toEqual(["tabindex-order"]);
    expect(rules(el({ tabIndex: 0 }))).toEqual([]);
    expect(rules(el({ tabIndex: -1 }))).toEqual([]);
  });

  it("notes a div or span acting as a button or link, not a real one", () => {
    expect(rules(el({ tag: "span", a11y: { role: "link", name: "Pricing" } }))).toEqual(["semantic-tag"]);
    expect(rules(el({ a11y: { role: "button", name: "Go" } }))).toEqual([]);
  });

  it("notes a vague link and leaves a descriptive one alone", () => {
    expect(rules(el({ tag: "a", a11y: { role: "link", name: "Click here" } }))).toEqual(["link-text"]);
    expect(rules(el({ tag: "a", a11y: { role: "link", name: "2026 pricing" } }))).toEqual([]);
  });

  it("notes long lines only when the element's own text is long enough to fill them", () => {
    const wide = { tag: "p", styles: { fontSize: "16px" }, box: { width: 1100, height: 40 } };
    expect(rules(el({ ...wide, ownTextLength: 400 }))).toEqual(["line-length"]);
    expect(rules(el({ ...wide, ownTextLength: 40 }))).toEqual([]);
    expect(rules(el({ ...wide, tag: "div", text: "a wrapper ".repeat(12), ownTextLength: 0 }))).toEqual([]);
    expect(rules(el({ ...wide, box: { width: 520, height: 80 }, ownTextLength: 400 }))).toEqual([]);
  });
});

describe("analyzeElement: a snapshot an agent wrote by hand", () => {
  it("measures contrast from the two colors it is given", () => {
    const [f] = analyzeElement(el({ text: "Tour", styles: { color: "rgb(174, 182, 194)", backgroundColor: "rgb(255, 255, 255)" } }));
    expect(f).toMatchObject({ ruleId: "contrast", selector: "#x" });
    expect(contrastRatio(f!.fix!.changes[0]!.to, "rgb(255, 255, 255)")!).toBeGreaterThan(4.5);
  });

  it("allows 3:1 for large text", () => {
    const grey = { color: "rgb(140, 140, 140)", backgroundColor: "rgb(255, 255, 255)" };
    expect(analyzeElement(el({ tag: "h1", text: "Hi", styles: { ...grey, fontSize: "32px" } }))).toEqual([]);
    expect(analyzeElement(el({ tag: "p", text: "Hi", styles: { ...grey, fontSize: "16px" } }))).toHaveLength(1);
  });

  it("says nothing about contrast with no text, or a background it cannot see through", () => {
    const low = { color: "rgb(200, 200, 200)", backgroundColor: "rgb(255, 255, 255)" };
    expect(analyzeElement(el({ tag: "input", styles: low }))).toEqual([]);
    expect(analyzeElement(el({ text: "Hi", styles: { color: "rgb(255, 255, 255)", backgroundColor: "rgba(255, 255, 255, 0.08)" } }))).toEqual([]);
  });

  it("finds nothing wrong with a good button", () => {
    const styles = { color: "rgb(255, 255, 255)", backgroundColor: "rgb(31, 27, 18)", fontSize: "15px" };
    expect(analyzeElement(el({ text: "Get started", styles, box: { width: 140, height: 48 } }))).toEqual([]);
  });
});
