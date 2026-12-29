import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crossBrowserFindings, resolveTargets } from "../src/cross-browser";

const flagged = (properties: string[], targets: string[]): string[] => crossBrowserFindings(properties, targets).map((f) => f.message);

describe("crossBrowserFindings", () => {
  it("compares versions: container-type arrived in Chrome 105", () => {
    expect(flagged(["container-type"], ["chrome 99"])).toHaveLength(1);
    expect(flagged(["container-type"], ["chrome 104"])).toHaveLength(1);
    expect(flagged(["container-type"], ["chrome 105"])).toEqual([]);
    expect(flagged(["container-type"], ["chrome 110"])).toEqual([]);
  });

  it("compares by number, not by text, and uses the oldest version in a range", () => {
    expect(flagged(["aspect-ratio"], ["safari 9.1"])).toHaveLength(1);
    expect(flagged(["aspect-ratio"], ["ios_saf 14.5-14.8"])).toHaveLength(1);
    expect(flagged(["aspect-ratio"], ["ios_saf 15.0-15.1"])).toEqual([]);
  });

  it("flags a property a browser never had, and names every browser in one finding", () => {
    const [message, ...rest] = flagged(["gap", "color"], ["ie 11", "ie 10", "chrome 120"]);
    expect(rest).toEqual([]);
    expect(message).toMatch(/gap.*ie 11.*ie 10/);
  });

  it("does not guess: unknown properties, browsers and versions are left out", () => {
    expect(flagged(["--brand", "not-a-real-property"], ["ie 11"])).toEqual([]);
    expect(flagged(["container-type"], ["op_mini all", "kaios 2.5"])).toEqual([]);
    expect(flagged(["container-type"], ["safari TP"])).toEqual([]);
  });

  it("does not guess about vendor prefixes", () => {
    expect(flagged(["user-select"], ["safari 17"])).toEqual([]);
  });
});

describe("resolveTargets", () => {
  it("reads the project's own list", () => {
    const project = mkdtempSync(join(tmpdir(), "loupe-targets-"));
    writeFileSync(join(project, ".browserslistrc"), "chrome 99\n");
    expect(resolveTargets(project)).toEqual({ browsers: ["chrome 99"], problems: [] });
  });

  it.each([
    ["a typing mistake", "last 2 versoins\n", /Unknown browser query/],
    ["a shared list that is not installed", "extends browserslist-config-that-is-not-there\n", /browserslist-config-that-is-not-there/],
  ])("uses the defaults when the list has %s, and says why", (_name, list, why) => {
    const project = mkdtempSync(join(tmpdir(), "loupe-targets-"));
    writeFileSync(join(project, ".browserslistrc"), list);
    const { browsers, problems } = resolveTargets(project);
    expect(browsers).toEqual(resolveTargets().browsers);
    expect(problems).toEqual([expect.stringMatching(/^Your own browser list, because it could not be read \(.*\)\. The usual browsers were used\.$/)]);
    expect(problems[0]).toMatch(why);
  });

  it("uses the common defaults without a project, wherever the daemon was started", () => {
    const { browsers: targets, problems } = resolveTargets();
    expect(problems).toEqual([]);
    expect(targets.length).toBeGreaterThan(5);
    expect(targets.every((t) => /\S+\s+\S+/.test(t))).toBe(true);
  });
});
