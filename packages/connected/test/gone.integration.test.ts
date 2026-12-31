import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { BrowserContext, Page } from "playwright";
import { createSelectionStore } from "../src/selection-store";
import { startBridge } from "../src/ws-bridge";
import { portOf } from "./helpers/daemon";
import { connectPanel, openBrowser, openPanel, Popover, scriptOf } from "./helpers/extension";
import { page as html, serve, type Site } from "./helpers/serve";
import { tempFolder } from "./helpers/temp";

// Whatever takes a page away, the panel learns it from Chrome, and what was picked there is gone for an agent too.
let site: Site;
let isServed = true;
let context: BrowserContext;
let bridge: ReturnType<typeof startBridge>;
let project: string;
const store = createSelectionStore();
beforeAll(async () => {
  project = tempFolder("gone-project");
  site = await serve((req, res) => {
    if (!isServed) return void req.socket.destroy();
    res.writeHead(200, { "content-type": "text/html" }).end(html(`<input aria-label="Card" value="4111 1111"><p id="one" style="color:#bbb">Some words</p>`));
  });
  bridge = startBridge(0, store);
  context = await openBrowser(await portOf(bridge));
});
afterAll(async () => {
  await context?.close();
  await new Promise<void>((r) => void bridge?.close(() => r()));
  await site?.close();
});

// Also after a test that fails, so the next one starts with nothing. The first tab keeps the browser open.
afterEach(async () => {
  for (const page of context.pages().slice(1)) await page.close().catch(() => {});
});

const cdp = async (page: Page, method: string, params = {}): Promise<unknown> => (await context.newCDPSession(page)).send(method as never, params as never);
const tabIs = (panel: Page, path: string): Promise<{ id: number } | undefined> => panel.evaluate(`chrome.tabs.query({}).then((all) => all.find((t) => t.url === ${JSON.stringify(site.url + path)}))`);
let pages = 0;
// A page with a pick and an added picture that an agent has, and the panel beside it. Inspect is on, but not in a
// panel that was opened after the pick.
async function picked({ openedLater = false } = {}): Promise<{ page: Page; path: string; panel: Page; pick(on: Page): Promise<void> }> {
  isServed = true;
  store.set(null);
  const path = `/app${++pages}`;
  const page = await context.newPage();
  await page.goto(site.url + path);
  const openHere = async (): Promise<Page> => {
    const panel = await openPanel(context);
    await connectPanel(panel, project);
    await page.bringToFront();
    return panel;
  };
  let panel = await openHere();
  const pick = async (on: Page): Promise<void> => {
    const popover = await Popover.of(on);
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await on.click("#one", { position: { x: 5, y: 5 } });
    await popover.waitFor(/p#one.*Copy for your agent/);
    await expect.poll(() => store.get()?.label, { timeout: 5000 }).toBe("p#one");
  };
  await pick(page);
  if (openedLater) {
    await panel.close();
    await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
    panel = await openHere();
    await expect.poll(() => store.get()?.label, { timeout: 5000 }).toBe("p#one");
    await panel.getByRole("button", { name: "Inspect element" }).waitFor();
  }
  await page.waitForTimeout(1100); // Chrome allows two pictures a second
  await panel.getByRole("button", { name: "Add a picture" }).click();
  await expect.poll(() => Boolean(store.get()?.screenshot), { timeout: 10_000 }).toBe(true);
  return { page, path, panel, pick };
}

const WAYS: Record<string, (page: Page, panel: Page, path: string) => Promise<unknown>> = {
  "a reload": (page) => page.reload(),
  "a reload when the server is off": (page) => ((isServed = false), page.reload().catch(() => {})),
  "a crash": async (page) => void cdp(page, "Page.crash").catch(() => {}),
  "Chrome putting it to sleep": async (_page, panel, path) => panel.evaluate(`chrome.tabs.discard(${(await tabIs(panel, path))!.id}).then(() => {})`),
  "another page": (page) => page.goto(`${site.url}/else`),
  "one of Chrome's own pages": (page) => page.goto("chrome://version"),
};
it.each(Object.keys(WAYS).flatMap((way) => [["in front", way], ["behind another tab", way]] as const))("%s, %s takes the pick and its picture from an agent and from the panel", async (where, way) => {
  const { page, path, panel } = await picked({ openedLater: true });
  const other = await context.newPage();
  await other.goto(`${site.url}/other`);
  if (where === "in front") await page.bringToFront();
  await expect.poll(() => store.get()?.label).toBe("p#one");
  await WAYS[way]!(page, panel, path);
  await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
  // For good, and not until the page is asked again.
  await page.waitForTimeout(500).catch(() => {});
  if (where !== "in front" && way !== "a crash" && !/sleep/.test(way)) await page.bringToFront();
  await new Promise((r) => setTimeout(r, 500));
  expect(store.get()).toBe(null);
  if (where === "in front") expect(await panel.locator("#summary").innerText()).not.toMatch(/p#one/);
}, 60_000);

it("a page that comes back fine behind another tab has no pick, and the next one there works", async () => {
  const { page, panel, pick } = await picked();
  const other = await context.newPage();
  await other.goto(`${site.url}/other`);
  await page.reload();
  await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
  await page.bringToFront();
  await pick(page);
  expect(store.get()?.screenshot).toBeUndefined();
}, 60_000);

// Chrome keeps the page as it was, with loupe in it.
it("the Back button does not give an agent the pick again", async () => {
  const { page, path, panel } = await picked();
  const wrong: string[] = [];
  panel.on("console", (m) => m.type() !== "log" && wrong.push(m.text()));
  await page.goto(`${site.url}/else`);
  await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
  // Playwright does not see such a page come back, so nobody can wait for it here.
  void page.goBack({ timeout: 1000 }).catch(() => {});
  await expect.poll(() => tabIs(panel, path), { timeout: 5000 }).toBeTruthy();
  await panel.waitForTimeout(1500);
  expect(store.get()).toBe(null);
  expect(await panel.locator("#summary").innerText()).not.toMatch(/p#one/);
  // Chrome lists an extension's errors for everyone to see.
  expect(wrong).toEqual([]);
}, 60_000);

// Chrome can say that a page has gone after the next one has answered.
it("a page that has gone takes nothing from the one after it", async () => {
  const { page, panel, pick } = await picked();
  await panel.evaluate(`
    globalThis.cuts = [];
    const real = chrome.tabs.connect.bind(chrome.tabs);
    chrome.tabs.connect = (...asked) => {
      const line = real(...asked);
      const add = line.onDisconnect.addListener.bind(line.onDisconnect);
      line.onDisconnect.addListener = (cut) => (cuts.push(cut), add(cut));
      return line;
    };
  `);
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
    await pick(page);
  }
  expect(await panel.evaluate("cuts.length")).toBe(2);
  await panel.evaluate("cuts[0]()");
  await page.waitForTimeout(500);
  expect(store.get()?.label).toBe("p#one");
  await panel.evaluate("cuts[1]()");
  await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
}, 60_000);

// Goes to another page and back to the one that Chrome kept. Returns loupe's script in there.
async function awayAndBack(page: Page, panel: Page, path: string, meanwhile = async (): Promise<unknown> => 0): Promise<(expression: string) => Promise<unknown>> {
  await (await scriptOf(page))("globalThis.wasKept = true");
  await page.goto(`${site.url}/else`);
  await meanwhile();
  void page.goBack({ timeout: 1000 }).catch(() => {});
  const isBack = async (): Promise<boolean> => Boolean(await (panel.isClosed() ? page.url().endsWith(path) : tabIs(panel, path)));
  await expect.poll(isBack, { timeout: 10_000 }).toBe(true);
  await new Promise((r) => setTimeout(r, 1000));
  const loupe = await scriptOf(page);
  expect(await loupe("globalThis.wasKept")).toBe(true);
  return loupe;
}
// Whether a click on the page reaches it, and what loupe makes of it.
async function clickOn(page: Page, at: { x: number; y: number }, loupe: (expression: string) => Promise<unknown>): Promise<{ reached: unknown; popover: string }> {
  await loupe(`document.documentElement.removeAttribute("data-clicked")`);
  await page.mouse.click(at.x, at.y);
  await new Promise((r) => setTimeout(r, 700));
  return { reached: await loupe(`document.documentElement.getAttribute("data-clicked")`), popover: await (await Popover.of(page)).text() };
}
async function wordsAt(page: Page): Promise<{ x: number; y: number }> {
  await page.evaluate(() => document.addEventListener("click", (e) => (document.documentElement.dataset["clicked"] = (e.target as Element).id)));
  const { x, y } = (await page.locator("#one").boundingBox())!;
  return { x: x + 5, y: y + 5 };
}
const REACHED = { reached: "one", popover: "" };

it("after Back, a page that loupe picked in later stops with its panel", async () => {
  const { page, path, panel } = await picked();
  const at = await wordsAt(page);
  await panel.getByRole("button", { name: "Stop inspecting" }).click();
  const loupe = await awayAndBack(page, panel, path);
  expect(await clickOn(page, at, loupe)).toEqual(REACHED);
  await panel.getByRole("button", { name: "Inspect element" }).click();
  await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
  expect((await clickOn(page, at, loupe)).reached).toBe(null);
  await panel.close();
  await page.waitForTimeout(500).catch(() => {});
  expect(await clickOn(page, at, loupe)).toEqual(REACHED);
}, 60_000);

it("a page that was left while loupe picked there does not pick after Back, also when the panel is closed by then", async () => {
  const { page, path, panel } = await picked();
  const at = await wordsAt(page);
  const loupe = await awayAndBack(page, panel, path, () => panel.close());
  expect(await clickOn(page, at, loupe)).toEqual(REACHED);
}, 60_000);

// An answer that is on its way when Chrome keeps the page never comes.
it("a page that was left while its picture was taken shows loupe again after Back, and a preview works", async () => {
  const { page, path, panel } = await picked();
  const at = await wordsAt(page);
  const before = await scriptOf(page);
  await before(`(() => { const real = chrome.runtime.sendMessage; chrome.runtime.sendMessage = (m, ...a) => (m.type === "picture" && !globalThis.held ? ((globalThis.held = true), new Promise(() => {})) : real.call(chrome.runtime, m, ...a)); })()`);
  await panel.locator("#findings [data-do=preview]").first().click();
  await expect.poll(() => before("globalThis.held"), { timeout: 5000 }).toBe(true);
  const loupe = await awayAndBack(page, panel, path);
  // The first preview has made it dark.
  await loupe(`document.getElementById("one").style.setProperty("color", "#bbb", "important")`);
  await panel.getByRole("button", { name: "Inspect element" }).click();
  await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
  await page.mouse.click(at.x, at.y);
  const popover = await Popover.of(page);
  await popover.waitFor(/p#one.*Copy for your agent/);
  expect(await popover.isSeen()).toBe(true);
  await popover.press("preview");
  await popover.waitFor(/Fixed on the page/);
}, 60_000);

it("the numbers and the color preview are gone after Back, as after a reload, and the panel says so", async () => {
  const { page, path, panel } = await picked();
  await panel.getByRole("button", { name: "Focus order" }).click();
  await panel.locator("#status", { hasText: "Numbers show the order" }).waitFor();
  await panel.locator("#vision").selectOption({ index: 1 });
  await panel.locator("#status", { hasText: "Showing the page with" }).waitFor();
  const filter = `getComputedStyle(document.documentElement).filter`;
  expect(await (await scriptOf(page))(filter)).not.toBe("none");
  const loupe = await awayAndBack(page, panel, path);
  expect(await loupe(filter)).toBe("none");
  expect(await (await Popover.of(page)).numbers()).toEqual([]);
  expect([await panel.locator("#focus-order").getAttribute("aria-pressed"), await panel.locator("#vision").inputValue()]).toEqual(["false", ""]);
}, 60_000);

it("a tab that goes to a window of its own takes its pick from this panel, and one that is closed leaves nothing", async () => {
  const { page, path, panel } = await picked();
  // The panel's own list of tabs, and nothing else in it goes by a number.
  await panel.evaluate(`(() => { const real = Map.prototype.set; Map.prototype.set = function (key, value) { if (typeof key === "number" && value && "moves" in value) globalThis.list = this; return real.call(this, key, value); }; })()`);
  const other = await context.newPage();
  await other.goto(`${site.url}/other`);
  await expect.poll(() => panel.evaluate(`Boolean(globalThis.list)`)).toBe(true);
  const has = async (at: string): Promise<unknown> => panel.evaluate(`globalThis.list.has(${(await tabIs(panel, at))!.id})`);
  expect([await has(path), await has("/other")]).toEqual([true, true]);
  await panel.evaluate(`chrome.windows.create({ tabId: ${(await tabIs(panel, path))!.id} }).then(() => {})`);
  await expect.poll(() => store.get(), { timeout: 5000 }).toBe(null);
  expect(await has(path)).toBe(false);
  // Nobody would stop it there.
  await expect.poll(() => Popover.of(page).then((p) => p.text()), { timeout: 5000 }).toBe("");
  // The tab in front, because the panel shows that one.
  await other.bringToFront();
  const { id } = (await tabIs(panel, "/other"))!;
  await other.close();
  await panel.waitForTimeout(700);
  expect(await panel.evaluate(`globalThis.list.has(${id})`)).toBe(false);
}, 60_000);

it("a page that only says it is going keeps its pick", async () => {
  const { page, panel } = await picked();
  await page.evaluate(() => void window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await page.waitForTimeout(500);
  expect(await (await Popover.of(page)).text()).toMatch(/p#one/);
  expect(store.get()?.label).toBe("p#one");
  await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
}, 60_000);

it("a tab that Chrome only stops for a while keeps its pick and its picture", async () => {
  const { page, panel } = await picked();
  const other = await context.newPage();
  await other.goto(`${site.url}/other`);
  await cdp(page, "Page.setWebLifecycleState", { state: "frozen" });
  await other.waitForTimeout(1500);
  expect([store.get()?.label, Boolean(store.get()?.screenshot)]).toEqual(["p#one", true]);
}, 60_000);

it("picking goes on while one panel is still open, and ends with the last one", async () => {
  const { page, panel } = await picked();
  const second = await openPanel(context);
  await page.bringToFront();
  await expect.poll(() => second.locator("#summary").innerText(), { timeout: 5000 }).toMatch(/p#one/);
  const popover = await Popover.of(page);
  await second.close();
  await page.waitForTimeout(500);
  expect(await popover.text()).toMatch(/p#one/);
  await panel.close();
  await expect.poll(() => popover.text(), { timeout: 5000 }).toBe("");
}, 60_000);
