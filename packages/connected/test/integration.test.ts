import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderAndAnalyze, type UrlReport } from "../src/render";
import { page, serve, type Site } from "./helpers/serve";

const CSS = `
  :root { --text-base: 16px; --text-lg: 24px; --color-ink: #111827; }
  body { font-family: Inter, sans-serif; margin: 0; }
  h1 { font-family: Georgia, serif; font-size: 40px; }
  .note { font-family: Roboto, sans-serif; font-size: 13px; color: #555; }
  .ghost { color: #aeb6c2; background: #fff; font-size: 15px; padding: 4px 8px; border: 0; }
  .wide { width: 500px; height: 10px; }
  .grid { container-type: inline-size; }`;
const BODY = `
  <p class="note">Cashflow, foreseen</p>
  <button class="ghost">Watch the tour</button>
  <a href="#main" tabindex="2">Skip ahead</a>
  ${'<img src="data:,">'.repeat(3)}
  <div class="wide"></div><div class="grid"></div>`;

let site: Site;
beforeAll(async () => {
  site = await serve({ "/": page(BODY, CSS), "/many": page('<p style="color:#bbb">Pale</p>'.repeat(120)) });
});
afterAll(() => site?.close());

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "loupe-project-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}
const messages = (r: UrlReport, ruleId: string): string => r.findings.filter((f) => f.ruleId === ruleId).map((f) => f.message).join("\n");

describe("renderAndAnalyze on a real page", () => {
  it("puts loupe's and axe's failures in one list and one score, and runs Lighthouse", async () => {
    const report = await renderAndAnalyze(site.url);
    const rules = report.findings.map((f) => f.ruleId);
    expect(rules.filter((r) => r === "axe:image-alt")).toHaveLength(3);
    expect(rules.filter((r) => r === "contrast")).toHaveLength(1);
    expect(rules).toEqual(expect.arrayContaining(["font-variety", "tabindex-order", "responsive-overflow"]));
    expect(rules.some((r) => r.startsWith("system-"))).toBe(false);
    // One contrast failure and one kind of missing alt text in three places.
    expect(report.score).toBe(Math.round(100 * 0.88 * 0.88 ** (1 + Math.log10(3))));
    expect(report.checked).toBeGreaterThan(5);
    expect(typeof report.lighthouse!.accessibility).toBe("number");
  });

  it("checks every element, not the first 80", async () => {
    const report = await renderAndAnalyze(`${site.url}/many`);
    expect(report.findings.filter((f) => f.ruleId === "contrast")).toHaveLength(120);
  });

  it("uses the project's own tokens and browser list", async () => {
    const report = await renderAndAnalyze(
      site.url,
      project({ "loupe.tokens.json": '{"fontSizes":[16,24,40],"fontFamilies":["Inter"]}', ".browserslistrc": "chrome 99" }),
    );
    expect(messages(report, "system-font-size")).toMatch(/13px|15px/);
    expect(messages(report, "system-font-family")).toMatch(/Georgia/);
    expect(messages(report, "cross-browser")).toMatch(/container-type.*chrome 99/);
  });

  it("goes on without a browser list or a color it cannot read, and names them", async () => {
    const report = await renderAndAnalyze(site.url, project({ "loupe.tokens.json": '{"colors":["#111827","2563eb"]}', ".browserslistrc": "last 2 versoins" }));
    expect(report.score).toBeLessThan(100);
    expect(report.browsers.length).toBeGreaterThan(5);
    expect(report.notChecked).toEqual(expect.arrayContaining([expect.stringMatching(/^Your own browser list, because/), expect.stringMatching(/^The color "2563eb" in loupe\.tokens\.json/)]));
  });

  it("honors a tokens file that only lists fonts", async () => {
    const report = await renderAndAnalyze(site.url, project({ "loupe.tokens.json": '{"fontFamilies":["Inter"]}', ".browserslistrc": "chrome 120" }));
    expect(messages(report, "system-font-family")).toMatch(/Georgia/);
    expect(messages(report, "cross-browser")).not.toMatch(/container-type/);
  });
});
