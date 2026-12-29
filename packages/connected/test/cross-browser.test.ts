import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

  const TARGETS = { browserslist: ["chrome 99"] };
  const BROKEN = '{ "name": "shop", "browserslist": ["chrome 99",] }';
  const project = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "loupe-targets-"));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };

  it("says so when the list is in a package.json that cannot be read, and reads it again once it can", () => {
    const dir = project({ "package.json": BROKEN });
    const { browsers, problems } = resolveTargets(dir);
    expect(browsers).toEqual(resolveTargets().browsers);
    expect(problems).toEqual([expect.stringMatching(/^Your own browser list, because it could not be read \(package\.json: .*JSON.*\)\. The usual browsers were used\.$/)]);
    // The same loupe goes on running while somebody edits the file.
    writeFileSync(join(dir, "package.json"), JSON.stringify(TARGETS));
    expect(resolveTargets(dir)).toEqual({ browsers: ["chrome 99"], problems: [] });
    writeFileSync(join(dir, "package.json"), BROKEN);
    expect(resolveTargets(dir).problems).toHaveLength(1);
  });

  it("names the list it used instead when a folder above has one", () => {
    const dir = project({ ".browserslistrc": "chrome 98", "apps/shop/package.json": BROKEN });
    const { browsers, problems } = resolveTargets(join(dir, "apps/shop"));
    expect(browsers).toEqual(["chrome 98"]);
    expect(problems).toEqual([expect.stringMatching(/could not be read \(package\.json: .*\)\. The one in .*\.browserslistrc was used\.$/)]);
  });

  it.each([
    ["a list of its own next to a broken package.json", { ".browserslistrc": "chrome 99", "package.json": BROKEN }, "."],
    ["a list of its own under a broken package.json", { "package.json": BROKEN, "app/.browserslistrc": "chrome 99" }, "app"],
    ["a broken package.json that has no list", { "package.json": '{ "name": "shop", }' }, "."],
  ])("says nothing about %s", (_name, files, folder) => {
    expect(resolveTargets(join(project(files), folder)).problems).toEqual([]);
  });

  it("uses the common defaults without a project, wherever the daemon was started", () => {
    const { browsers: targets, problems } = resolveTargets();
    expect(problems).toEqual([]);
    expect(targets.length).toBeGreaterThan(5);
    expect(targets.every((t) => /\S+\s+\S+/.test(t))).toBe(true);
  });
});
