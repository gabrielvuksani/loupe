import { existsSync } from "node:fs";
import { launch } from "chrome-launcher";
import lighthouse from "lighthouse";
import { chromium } from "playwright";
import { launchProblem } from "./browser";

export interface LighthouseScores {
  performance: number | null;
  accessibility: number | null;
  "best-practices": number | null;
  seo: number | null;
}

const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"] as const;

// Lighthouse drives its own browser, so it gets the same address guard and sandbox.
export async function runLighthouse(url: string, proxy: string): Promise<LighthouseScores> {
  const chromePath = chromium.executablePath();
  // The launcher does not catch a missing program, and that would end loupe.
  if (!existsSync(chromePath)) throw new Error(launchProblem("Executable doesn't exist"));
  const chrome = await launch({
    chromePath,
    handleSIGINT: false, // bin.ts decides what ends, and when
    chromeFlags: [
      "--headless=new",
      "--disable-gpu",
      `--proxy-server=${proxy}`,
      "--proxy-bypass-list=<-loopback>",
      ...(process.env["LOUPE_NO_SANDBOX"] ? ["--no-sandbox"] : []),
    ],
  });
  const kill = (): void => chrome.kill();
  process.once("exit", kill);
  try {
    const result = await lighthouse(url, { port: chrome.port, output: "json", onlyCategories: [...CATEGORIES], logLevel: "silent" });
    if (result?.lhr.runtimeError) throw new Error(result.lhr.runtimeError.message);
    const score = (id: string): number | null => {
      const value = result?.lhr.categories[id]?.score;
      return value == null ? null : Math.round(value * 100);
    };
    return Object.fromEntries(CATEGORIES.map((id) => [id, score(id)])) as unknown as LighthouseScores;
  } finally {
    process.off("exit", kill);
    kill();
  }
}
