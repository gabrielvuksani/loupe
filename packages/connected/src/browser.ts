import { chromium, type BrowserContextOptions, type Page } from "playwright";
import type { InPage } from "@loupe/engine/in-page";
import { assertWebUrl, startAddressGuard, type AddressGuard } from "./address-guard";
import { inPageScript } from "./in-page-script";

// Set by the script loupe loads into every page it opens.
declare global {
  var __loupe: InPage;
}

// Opens the page in a fresh browser window with loupe's checks loaded.
export type Open = (look?: BrowserContextOptions) => Promise<Page>;

// A browser for one job. Everything it loads goes through the address guard.
export async function withBrowser<T>(url: string, use: (open: Open, guard: AddressGuard) => Promise<T>): Promise<T> {
  assertWebUrl(url);
  const guard = await startAddressGuard();
  try {
    const browser = await chromium
      .launch({ proxy: { server: guard.url, bypass: "<-loopback>" }, chromiumSandbox: !process.env["LOUPE_NO_SANDBOX"] })
      .catch((e: unknown) => {
        throw new Error(launchProblem(String(e)));
      });
    try {
      return await use(async (look) => {
        const page = await (await browser.newContext(look)).newPage();
        await goto(page, url, guard);
        await page.evaluate(inPageScript());
        return page;
      }, guard);
    } finally {
      await browser.close();
    }
  } finally {
    await guard.close();
  }
}

async function goto(page: Page, url: string, guard: AddressGuard): Promise<void> {
  // Where the page was heading last, after any redirects.
  let heading = url;
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) heading = r.url();
  });
  try {
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    // A script can send the page on right after it loads.
    await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {});
    if (page.url().startsWith("chrome-error:")) throw new Error("the page moved on to one that failed to load");
  } catch (e) {
    const target = new URL(heading);
    if (guard.refused.some((r) => r.startsWith(`${target.hostname}:`))) {
      throw new Error(`loupe will not open ${target.host}. That address can hand out a cloud computer's credentials.`);
    }
    throw new Error(`loupe could not open ${url}. Is the site running? (${String(e).split("\n")[0]!.replace(/^Error: /, "")})`);
  }
}

export function launchProblem(message: string): string {
  if (/Executable doesn't exist|playwright install/i.test(message)) return "loupe's browser is not installed yet. Run: npx loupe-cli install-browser";
  if (/No usable sandbox/i.test(message)) return "The browser could not start its sandbox. In a container or CI, set LOUPE_NO_SANDBOX=1 and only open pages you trust.";
  return `The browser did not start. ${message.split("\n")[0]}`;
}
