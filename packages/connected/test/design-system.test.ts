import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDesignSystem } from "../src/design-system";

function project(tokens?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "loupe-tokens-"));
  if (tokens) writeFileSync(join(dir, "loupe.tokens.json"), tokens);
  return dir;
}

describe("loadDesignSystem", () => {
  it("reads every list in loupe.tokens.json", () => {
    const tokens = '{"$schema":"x","fontSizes":[16,24.5],"colors":["#2563eb"],"spacing":[8],"fontFamilies":["Inter"]}';
    expect(loadDesignSystem(project(tokens))).toEqual({ system: { fontSizes: [16, 24.5], colors: ["#2563eb"], spacing: [8], fontFamilies: ["Inter"] }, problems: [] });
  });

  it("has nothing to say when there is no file", () => {
    expect(loadDesignSystem(project())).toEqual({ system: {}, problems: [] });
  });

  it.each([
    ['{ "fontSizes": [12, 14,], }', /not valid JSON/],
    ["[]", /has none that loupe can use.*fontSizes, spacing, colors, fontFamilies/],
    ["null", /has none that loupe can use/],
    ['{"colors":[]}', /has none that loupe can use/],
    ['{"fontSizes":["12px","14px"]}', /"fontSizes".*list of numbers, in px, like \[12, 14, 16\]/],
    ['{"fontSizes":14}', /"fontSizes".*list of numbers/],
    ['{"colours":["#fff"]}', /"colours".*loupe reads fontSizes/],
  ])("names a file it cannot use, and why: %s", (tokens, reason) => {
    const { system, problems } = loadDesignSystem(project(tokens));
    expect(system).toEqual({});
    expect(problems).toEqual([expect.stringMatching(/loupe\.tokens\.json/)]);
    expect(problems[0]).toMatch(reason);
  });

  it("keeps the usable part of a list and names the rest", () => {
    const { system, problems } = loadDesignSystem(project('{"fontSizes":[16,"x",24]}'));
    expect(system).toEqual({ fontSizes: [16, 24] });
    expect(problems).toEqual([expect.stringMatching(/Some of "fontSizes"/)]);
  });

  it("names every color it cannot read, and keeps the others", () => {
    const { system, problems } = loadDesignSystem(project('{"colors":["2563eb","var(--brand)","#111827","oklch(60% 0.18 260)","blurple"]}'));
    expect(system).toEqual({ colors: ["#111827", "oklch(60% 0.18 260)"] });
    expect(problems).toEqual(['The colors "2563eb", "var(--brand)", "blurple" in loupe.tokens.json, because loupe cannot read them. Write a color like "#2563eb" or "oklch(60% 0.18 260)".']);
    expect(loadDesignSystem(project('{"colors":["2563eb"]}'))).toEqual({ system: {}, problems: [expect.stringMatching(/^The color "2563eb" in/)] });
  });
});
