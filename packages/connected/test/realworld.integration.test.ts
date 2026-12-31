import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { profilesAnswer } from "../src/answer";
import { inPageScript } from "../src/in-page-script";
import { renderProfiles } from "../src/render";

// loupe next to plain axe-core on the same load of real pages. It needs the network and the pages
// change, so it only runs when asked for: LOUPE_LIVE_REALWORLD=1 pnpm test:integration realworld
const PAGES = (process.env["LOUPE_REALWORLD_PAGES"] ?? "https://www.gov.uk/ https://tailwindcss.com/ https://news.ycombinator.com/").split(" ");
const AXE = fileURLToPath(new URL("../../extension/node_modules/axe-core/axe.js", import.meta.url));

type Counts = Record<string, number>;

describe.runIf(process.env["LOUPE_LIVE_REALWORLD"])("loupe agrees with axe on", () => {
  it.each(PAGES)("%s", async (url) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: "load", timeout: 60_000 });
      await page.waitForTimeout(1000);
      await page.evaluate(inPageScript());
      const loupe = await page.evaluate(() => __loupe.audit());
      await page.evaluate(readFileSync(AXE, "utf8"));
      const axe: Counts = await page.evaluate(async () => {
        const options = { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, iframes: false };
        const { violations } = await (globalThis as unknown as { axe: { run(c: Document, o: object): Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } }).axe.run(document, options);
        return Object.fromEntries(violations.map((v) => [v.id, v.nodes.length]));
      });
      const ours: Counts = {};
      for (const f of loupe.findings.filter((x) => x.category === "a11y")) {
        const id = { contrast: "color-contrast", "target-size": "target-size" }[f.ruleId] ?? f.ruleId.replace("axe:", "");
        ours[id] = (ours[id] ?? 0) + 1;
      }
      const notes = loupe.findings.length - loupe.findings.filter((x) => x.category === "a11y").length;
      process.stdout.write(`\n${url}\n  score ${loupe.score}, ${loupe.checked} elements, ${notes} notes\n  loupe ${JSON.stringify(ours)}\n  axe   ${JSON.stringify(axe)}\n  not checked: ${loupe.notChecked.join(" ") || "nothing"}\n`);
      // Controls at the browser's own size are the one thing loupe leaves out on purpose.
      const { "target-size": ourTargets = 0, ...ourRest } = ours;
      const { "target-size": axeTargets = 0, ...axeRest } = axe;
      expect(ourRest).toEqual(axeRest);
      expect(ourTargets).toBeLessThanOrEqual(axeTargets);
      expect(new Set(loupe.findings.map((f) => `${f.ruleId} ${f.selector} ${f.message}`)).size).toBe(loupe.findings.length);
    } finally {
      await browser.close();
    }
  }, 120_000);
});

describe.runIf(process.env["LOUPE_LIVE_REALWORLD"])("an agent can read the whole answer about", () => {
  it.each(PAGES)("%s in six sizes and themes", async (url) => {
    const report = await renderProfiles(url);
    const answer = profilesAnswer(report);
    process.stdout.write(`\n${url}\n  ${JSON.stringify(report).length} characters found, ${answer.length} given\n  scores ${JSON.stringify(JSON.parse(answer).scores)}, left out: ${JSON.parse(answer).leftOut ?? "nothing"}\n`);
    expect(answer.length).toBeLessThan(50_000);
  }, 180_000);
});
