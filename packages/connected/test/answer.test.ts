import { describe, expect, it } from "vitest";
import { profileDelta, type Finding } from "@loupe/engine";
import { MAX_ANSWER_CHARS, profilesAnswer, reverifyAnswer, urlAnswer } from "../src/answer";

const contrast = (i: number, over: Partial<Finding> = {}): Finding => ({
  ruleId: "contrast", title: "Low text contrast", category: "a11y", severity: "medium", selector: `tr:nth-of-type(${i}) > td > a`, label: "a", message: "Text contrast is 3.5:1.",
  fix: { changes: [{ property: "color", from: "#828282", to: "#6f6f6f" }], rationale: "passes" }, ...over,
});
const note: Finding = { ruleId: "line-length", title: "Long lines", category: "note", severity: "low", selector: "p", message: "Long." };
const alt: Finding = { ruleId: "axe:image-alt", title: "Alt", category: "a11y", severity: "high", selector: "img", message: "No alt." };
const audit = (findings: Finding[]) => ({ findings, score: 38, checked: 900, notChecked: ["1 embedded frame."] });
const visit = { url: "https://x.test/", notices: ["error 404"] };
const many = Array.from({ length: 400 }, (_, i) => contrast(i));
// Every one with a message of its own, so none can be grouped.
const allDifferent = Array.from({ length: 3000 }, (_, i) => contrast(i, { message: `Text contrast is ${i}:1. ${"\u65e5".repeat(40)}` }));

describe("answers to agents", () => {
  it("say a problem once, most serious first, with its places and how many more there are", () => {
    const answer = JSON.parse(urlAnswer({ ...visit, ...audit([note, ...many, alt]), browsers: ["chrome 120"], lighthouse: null }));
    expect(answer).toMatchObject({ url: visit.url, notices: ["error 404"], score: 38, checked: 900, notChecked: ["1 embedded frame."], lighthouse: null });
    expect(answer.problems.map((p: { rule: string }) => p.rule)).toEqual(["axe:image-alt", "contrast", "line-length"]);
    expect(answer.problems[1]).toMatchObject({ fix: "color: #6f6f6f", severity: "medium" });
    expect(answer.problems[1].places).toHaveLength(20);
    expect(answer.problems[1].morePlaces).toBe(380);
    expect(answer.leftOut).toBeUndefined();
  });

  it("give the scores and the comparison, not every list for every size", () => {
    const profiles = [{ profile: "desktop light", ...audit([alt, contrast(1)]) }, { profile: "phone dark", ...audit([alt, contrast(1, { message: "2:1" })]) }];
    const answer = JSON.parse(profilesAnswer({ ...visit, profiles, delta: profileDelta(profiles) }));
    expect(answer.scores).toEqual({ "desktop light": 38, "phone dark": 38 });
    expect(answer.everywhere.map((p: { rule: string }) => p.rule)).toEqual(["axe:image-alt"]);
    expect(answer.dependsOnSizeOrTheme.map((p: { in: string[] }) => p.in)).toEqual([["desktop light"], ["phone dark"]]);
    expect(answer.profiles).toBeUndefined();
  });

  it("say which fixes did not work, one by one when there are few", () => {
    const fix = { selector: "p", property: "color", to: "red" };
    const report = (n: number) => ({ ...visit, before: audit(many), after: audit([alt]), applied: [...Array(n).fill({ ...fix, result: "applied" as const }), { ...fix, selector: "#gone", result: "not found" as const }], visualDelta: { changedPixels: 9 } });
    const few = JSON.parse(reverifyAnswer(report(2)));
    expect(few).toMatchObject({ score: { before: 38, after: 38 }, fixes: { applied: 2, "not found": 1 }, stillThere: [{ rule: "axe:image-alt" }] });
    expect(few.applied).toHaveLength(3);
    const lots = JSON.parse(reverifyAnswer(report(500)));
    expect(lots.applied).toBeUndefined();
    expect(lots.notApplied).toEqual([{ ...fix, selector: "#gone", result: "not found" }]);
  });

  it("leave out the least serious first, whichever list it is in", () => {
    const notes = Array.from({ length: 310 }, (_, i) => ({ ...note, selector: `#n${i}`, message: `This line is ${i} long. ${"x".repeat(120)}` }));
    const dark = contrast(1, { severity: "high" });
    const profiles = [{ profile: "light", ...audit(notes) }, { profile: "dark", ...audit([...notes, dark]) }];
    const text = profilesAnswer({ ...visit, profiles, delta: profileDelta(profiles) });
    const answer = JSON.parse(text);
    expect(answer.dependsOnSizeOrTheme.map((p: { severity: string }) => p.severity)).toEqual(["high"]);
    expect(answer.everywhere.length + Number(answer.leftOut.match(/^\d+/)[0])).toBe(310);
    expect(text.length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
  });

  it("stay short on the worst page, and count everything that was left out", () => {
    const profiles = ["a", "b"].map((profile) => ({ profile, ...audit(profile === "a" ? allDifferent : [contrast(1, { selector: "x".repeat(1_000_000) })]) }));
    const answers = [
      urlAnswer({ ...visit, ...audit(allDifferent), browsers: [], lighthouse: null }),
      profilesAnswer({ ...visit, profiles, delta: profileDelta(profiles) }),
      reverifyAnswer({ ...visit, before: audit([]), after: audit(allDifferent), applied: [], visualDelta: { changedPixels: 0 } }),
    ];
    for (const text of answers) {
      expect(text.length).toBeLessThanOrEqual(MAX_ANSWER_CHARS);
      expect(text.length).toBeGreaterThan(MAX_ANSWER_CHARS * 0.6);
    }
    const { problems, leftOut } = JSON.parse(answers[0]!);
    expect(problems.length + Number(leftOut.match(/^\d+/)![0])).toBe(3000);
  });
});
