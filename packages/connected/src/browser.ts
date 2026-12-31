import { chromium, type BrowserContextOptions, type Page, type Request } from "playwright";
import { addressOf } from "@loupe/engine";
import type { InPage } from "@loupe/engine/in-page";
import { assertWebUrl, startAddressGuard, type AddressGuard } from "./address-guard";
import { inPageScript } from "./in-page-script";

// Set by the script loupe loads next to every page it opens.
declare global {
  var __loupe: InPage;
}

// Runs a function next to the page: the same elements, but a world of its own. The page's scripts
// cannot see it, or swap anything it uses. The function cannot use anything outside itself.
export type Beside = <T, A = void>(work: (given: A) => T | Promise<T>, given?: A) => Promise<T>;

export async function loadChecks(page: Page): Promise<Beside> {
  const browser = await page.context().newCDPSession(page);
  const { frameTree } = await browser.send("Page.getFrameTree");
  const { executionContextId: contextId } = await browser.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "loupe" });
  const evaluate = async (expression: string): Promise<unknown> => {
    const { result, exceptionDetails } = await browser
      .send("Runtime.evaluate", { contextId, expression, awaitPromise: true, returnByValue: true })
      .catch(() => {
        throw new Error("The page moved on while loupe was checking it. Try again.");
      });
    if (exceptionDetails) throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]!.replace(/^\w*Error: /, ""));
    return result.value;
  };
  await evaluate(`${inPageScript()}\n;0`);
  return <T, A>(work: (given: A) => T | Promise<T>, given?: A) => evaluate(`(${work})(${JSON.stringify(given) ?? ""})`) as Promise<T>;
}

export interface Opened {
  page: Page;
  beside: Beside;
  // Why this may not be the page that was asked for. Usually empty.
  notices: string[];
}

// Opens the page in a fresh browser window with loupe's checks loaded.
export type Open = (look?: BrowserContextOptions) => Promise<Opened>;

// Chrome gives letters colored edges on some computers, and stops that while the part they are in scrolls. Then two
// pictures of the same thing are not the same.
export const STEADY_LETTERS = "--disable-lcd-text";

// A browser for one job. Everything it loads goes through the address guard.
export async function withBrowser<T>(url: string, use: (open: Open, guard: AddressGuard) => Promise<T>): Promise<T> {
  assertWebUrl(url);
  const guard = await startAddressGuard();
  try {
    const browser = await chromium
      .launch({
        proxy: { server: guard.url, bypass: "<-loopback>" },
        chromiumSandbox: !process.env["LOUPE_NO_SANDBOX"],
        args: [STEADY_LETTERS],
        // Playwright would end loupe at once, before its agents. bin.ts decides what ends, and when.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
      .catch((e: unknown) => {
        throw new Error(launchProblem(String(e)));
      });
    try {
      return await use(async (look) => {
        const page = await (await browser.newContext(look)).newPage();
        const notices = await goto(page, url, guard);
        return { page, beside: await loadChecks(page), notices };
      }, guard);
    } finally {
      await browser.close();
    }
  } finally {
    await guard.close();
  }
}

async function goto(page: Page, url: string, guard: AddressGuard): Promise<string[]> {
  // Where the page was heading last, after any redirects, and how the server answered.
  let heading = url;
  let status = 0;
  const isThePage = (r: Request): boolean => r.isNavigationRequest() && r.frame() === page.mainFrame();
  page.on("request", (r) => {
    if (isThePage(r)) heading = r.url();
  });
  page.on("response", (r) => {
    if (isThePage(r.request())) status = r.status();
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
  return arrivalNotices(url, page.url(), status);
}

export function arrivalNotices(asked: string, arrived: string, status: number): string[] {
  const page = (url: string): string => addressOf(new URL(url).href);
  return [
    ...(page(asked) === page(arrived) ? [] : [`${asked} led to ${arrived}. These results are about the page it led to.`]),
    ...(status >= 400 ? [`The server answered with error ${status}, so this may be an error page and not the page you meant.`] : []),
  ];
}

export function launchProblem(message: string): string {
  if (/No usable sandbox/i.test(message)) return "The browser could not start its sandbox. In a container or CI, set LOUPE_NO_SANDBOX=1 and only open pages you trust.";
  // Before the next one: for this, Playwright names a command that starts the same way.
  if (/missing dependencies|loading shared libraries/i.test(message)) return "This computer is missing system libraries the browser needs. Run: npx playwright install-deps chromium";
  if (/Executable doesn't exist|playwright install/i.test(message)) return "loupe's browser is not installed yet. Run: npx loupe-cli install-browser";
  // Playwright can start with an empty line and draw a box around the rest.
  const lines = message.split("\n").map((l) => l.replace(/^(Error: )?browserType\.\w+:/, "").replace(/[\u2500-\u257f]/g, "").trim());
  return `The browser did not start. ${lines.find((l) => /[a-z]{2}/i.test(l)) ?? ""}`.trim();
}
