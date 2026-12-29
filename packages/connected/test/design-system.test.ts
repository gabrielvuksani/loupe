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
  it("reads every list in loupe.tokens.json and skips values of the wrong kind", () => {
    const tokens = '{"fontSizes":[16,"x",24],"colors":["#2563eb",3],"spacing":[8],"fontFamilies":["Inter"]}';
    expect(loadDesignSystem(project(tokens))).toEqual({ fontSizes: [16, 24], colors: ["#2563eb"], spacing: [8], fontFamilies: ["Inter"] });
  });

  it("is null when the file is missing, broken or empty", () => {
    for (const tokens of [undefined, "not json", "[]", "null", '{"colors":[]}']) expect(loadDesignSystem(project(tokens))).toBeNull();
  });
});
