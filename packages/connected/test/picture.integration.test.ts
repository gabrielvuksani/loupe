import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ServerResponse } from "node:http";
import type { BrowserContext, Page, Worker } from "playwright";
import { PNG } from "pngjs";
import { fitWindow, openBrowser, openPanel, Popover, scriptOf } from "./helpers/extension";
import { serve, type Site } from "./helpers/serve";

// A page that is stuck should fail here, not hold up the rest.
vi.setConfig({ testTimeout: 40_000 });

let site: Site;
let context: BrowserContext;
const waiting = new Set<ServerResponse>();
const button = `<button id="go" style="padding:20px">Go</button>`;
const field = (v: string, extra = ""): string => `<input id="card" style="font-size:26px;color:#c00" value="${v}" ${extra}>`;
const inShadow = (inner: string, mode = "closed"): string => `<x-a></x-a><script>document.querySelector("x-a").attachShadow({ mode: "${mode}" }).innerHTML = ${JSON.stringify(inner)}</script>`;

// Where on a page something can be typed. {v} is what, and {other} is another site.
const PLACES: Record<string, string> = {
  "a field": field("{v}"),
  "a field below the window": `<div style="height:3000px"></div>${field("{v}")}`,
  "a form that is not displayed": `<form style="display:none">${field("{v}")}</form>`,
  "a closed web component": inShadow(field("{v}")),
  "a frame": `<iframe src="/field?v={v}"></iframe>`,
  "a frame from another site": `<iframe src="{other}/field?v={v}"></iframe>`,
  "a frame in a frame from another site": `<iframe src="{other}/nested?v={v}"></iframe>`,
  "a frame that is not displayed": `<iframe style="display:none" src="/field?v={v}"></iframe>`,
  "a frame in a closed web component": inShadow(`<iframe src="/field?v={v}"></iframe>`),
  "a frame that may do nothing": `<iframe sandbox src="/field?v={v}"></iframe>`,
  "a frame that has its page in the HTML": `<iframe srcdoc='<input value="{v}">'></iframe>`,
  "a frame that has its page in its address": `<iframe src='data:text/html,<input value="{v}">'></iframe>`,
  "a frame that a script fills": `<iframe></iframe><script>document.querySelector("iframe").contentDocument.body.innerHTML = '<input value="{v}">'</script>`,
  "a frame that is an editor": `<iframe src="{other}/editor?v={v}"></iframe>`,
  "an object with a page in it": `<object type="text/html" data="/field?v={v}"></object>`,
};
const fill = (body: string, v: string, other: string): string => `<!doctype html><meta charset="utf-8">${button}${body.replaceAll("{v}", v).replaceAll("{other}", other)}`;

beforeAll(async () => {
  site = await serve((req, res) => {
    const url = new URL(req.url!, "http://x");
    const other = `http://localhost:${new URL(site.url).port}`;
    const html = (body: string, headers = {}): void => void res.writeHead(200, { "content-type": "text/html", ...headers }).end(body);
    const v = url.searchParams.get("v") ?? "";
    switch (url.pathname) {
      case "/place": return html(fill(PLACES[url.searchParams.get("in")!]!, v, other));
      case "/field": return html(`<!doctype html><input value="${v}">`);
      case "/nested": return html(`<!doctype html><p>x</p><iframe src="http://127.0.0.1:${new URL(site.url).port}/field?v=${v}"></iframe>`);
      case "/editor": return html(`<!doctype html><title>t</title><style>p{margin:0}</style><body><p>${v || "<br>"}</p><script>document.designMode = "on"; document.currentScript.remove()</script>`);
      case "/private": return html(`<!doctype html><body style="background:#c00">${button}`);
      case "/plain": return html(`<!doctype html>${field(v)}${button}`);
      // Frames that have no page of their own to type in.
      case "/silent": return html(`<!doctype html>${field(v)}${button}<iframe src="/never"></iframe>`);
      case "/half": return html(`<!doctype html>${field(v)}${button}<iframe src="/never-ends"></iframe>`);
      case "/nothing": return html(`<!doctype html>${button}<iframe></iframe><iframe src="about:blank"></iframe><iframe src="/gone"></iframe><iframe loading="lazy" style="margin-top:9000px" src="/field?v=x"></iframe>`);
      // Blocked advertising looks like this: Chrome shows an error of its own in the frame.
      case "/blocked": return html(`<!doctype html>${button}<iframe src="http://localhost:9/"></iframe><iframe src="${other}/forbids"></iframe>`);
      case "/forbids": return html("no", { "x-frame-options": "DENY" });
      case "/gone": return void res.writeHead(204).end();
      // Advertising often does this.
      case "/reloads": return html(`<!doctype html>${field(v)}${button}${`<iframe src="/again"></iframe>`.repeat(3)}`);
      case "/again": return html(`<!doctype html><p>ad</p><script>setTimeout(() => location.reload(), 40)</script>`);
      // From another site, so that it has a process of its own to block.
      case "/hangs": return html(`<!doctype html>${field(v)}${button}<iframe src="${other}/busy"></iframe>`);
      case "/busy": return html(`<!doctype html><script>setTimeout(() => { for (const end = Date.now() + 6000; Date.now() < end; ); }, 300)</script>`);
      // Nobody can look into these.
      case "/pdf": return html(`<!doctype html>${button}<iframe src="/form.pdf"></iframe>`);
      case "/form.pdf": return void res.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 99 99]/Parent 2 0 R>>endobj trailer<</Root 1 0 R>>");
      case "/extension": return html(`<!doctype html>${button}<iframe src="chrome-extension://abcdefghijklmnopabcdefghijklmnop/list.html"></iframe>`);
      case "/colors": return html(`<!doctype html><style>body{margin:0;font:20px Arial}</style><header style="position:sticky;top:0;height:60px;background:#def;padding:10px;box-sizing:border-box">Shop <a id="go" href="#">Cart</a></header><div style="height:400px;background:linear-gradient(#fd6,#06c)">${field(v, `style="margin:33.3px"`)}</div><dialog open id="note" style="top:300px;left:33.4px;margin:0;width:199.5px">Saved</dialog>`);
      case "/never-ends": return void (waiting.add(res), res.writeHead(200, { "content-type": "text/html" }).write("<!doctype html><p>And then nothing"));
      default: return void waiting.add(res);
    }
  });
  context = await openBrowser();
});
afterAll(async () => {
  for (const res of waiting) res.destroy();
  await context?.close();
  await site?.close();
});

// Also when a test failed: a page that is left open holds up every one after it.
afterEach(async () => {
  for (const open of context.pages().slice(1)) await open.close();
});

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
// Chrome takes two pictures a second.
const quota = (): Promise<void> => wait(1100);

async function visit(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(site.url + path, { waitUntil: "commit" });
  await page.locator("#go").waitFor({ state: "attached" });
  // Its frame shares a process with the one of the test before, which can still be busy.
  if (path.startsWith("/hangs")) await expect.poll(() => page.frames().some((f) => f.url().endsWith("/busy")), { timeout: 10_000 }).toBe(true);
  await wait(700);
  return page;
}
const background = async (): Promise<Worker> => context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

// Asks the way loupe's own script in the page does, for one element or the whole window.
const askFor = (selector: string, byPerson: boolean): string =>
  `(() => { const { left, top, width, height } = "${selector}" === "window" ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : document.querySelector("${selector}").getBoundingClientRect(); return chrome.runtime.sendMessage({ type: "picture", rect: { left, top, width, height }, view: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio, byPerson: ${byPerson} }); })()`;
const read = (picture: string): PNG => PNG.sync.read(Buffer.from(picture.split(",")[1]!, "base64"));
type Said = { png: PNG } | { why: string };
const heard = ({ ok, error }: { ok?: { image: string | null; why?: string }; error?: string }): Said => (ok?.image ? { png: read(ok.image) } : { why: ok?.why ?? error ?? "nothing" });
async function of(page: Page, selector: string, { byPerson = false } = {}): Promise<Said> {
  const loupe = await scriptOf(page);
  await quota();
  return heard((await loupe(askFor(selector, byPerson))) as Parameters<typeof heard>[0]);
}
const why = (said: Said): string => ("why" in said ? said.why : "a picture");
const pictured = (said: Said): PNG => {
  if ("why" in said) throw new Error(`no picture: ${said.why}`);
  return said.png;
};

// What Chrome gives for the whole window.
async function windowOf(): Promise<PNG> {
  await quota();
  return read(await (await background()).evaluate(() => (globalThis as unknown as { chrome: { tabs: { captureVisibleTab(o: object): Promise<string> } } }).chrome.tabs.captureVisibleTab({ format: "png" })));
}
// Whether a picture is that part of the window, to the last pixel, with six of the page's pixels around it.
async function isAsSeen(page: Page, png: PNG, selector: string): Promise<boolean> {
  const screen = await windowOf();
  const { x, y, width, height, scale } = await page.$eval(selector, (el) => ({ ...(el.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number }), scale: devicePixelRatio }));
  const [left, top] = [Math.max(0, Math.floor((x - 6) * scale)), Math.max(0, Math.floor((y - 6) * scale))];
  const [right, bottom] = [Math.min(screen.width, Math.ceil((x + width + 6) * scale)), Math.min(screen.height, Math.ceil((y + height + 6) * scale))];
  const seen = new PNG({ width: right - left, height: bottom - top });
  PNG.bitblt(screen, seen, left, top, seen.width, seen.height, 0, 0);
  return png.width === seen.width && png.height === seen.height && png.data.equals(seen.data);
}
const inks = ({ data }: PNG): number => {
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i]! > 150 && data[i + 1]! < 90 && data[i + 2]! < 90) n++;
  return n;
};

// Counts the pictures Chrome is asked for, in loupe's own background. `slow` makes it take that long to say which
// tab is on screen, which loupe asks just before.
async function countShots(slow = 0): Promise<() => Promise<number>> {
  const worker = await background();
  type Scope = { shots: number; before?: () => void; chrome: { tabs: Record<"captureVisibleTab" | "query", (...a: unknown[]) => Promise<unknown>> } };
  await worker.evaluate((ms) => {
    const scope = globalThis as unknown as Scope;
    scope.before?.();
    const { captureVisibleTab, query } = scope.chrome.tabs;
    scope.before = () => Object.assign(scope.chrome.tabs, { captureVisibleTab, query });
    scope.shots = 0;
    scope.chrome.tabs.captureVisibleTab = (...a) => (scope.shots++, captureVisibleTab(...a));
    if (ms) scope.chrome.tabs.query = async (...a) => (await new Promise((r) => setTimeout(r, ms)), query(...a));
  }, slow);
  onTestFinished(() => worker.evaluate(() => (globalThis as unknown as Scope).before?.()));
  return () => worker.evaluate(() => (globalThis as unknown as Scope).shots);
}

// The same on a normal screen, on one with more pixels, and when the browser is zoomed.
async function showsTheScreen(): Promise<void> {
  const empty = await visit("/colors");
  for (const selector of ["#go", "#note"]) expect([selector, await isAsSeen(empty, pictured(await of(empty, selector)), selector)]).toEqual([selector, true]);
  await empty.close();
  const typed = await visit("/colors?v=4111 1111");
  expect(why(await of(typed, "#note"))).toBe("typed");
  for (const selector of ["#card", "#note"]) {
    const png = pictured(await of(typed, selector, { byPerson: true }));
    expect([selector, await isAsSeen(typed, png, selector), inks(png) > 100]).toEqual([selector, true, selector === "#card"]);
  }
}

describe("something typed anywhere on the page", () => {
  it.each(Object.keys(PLACES))("means no picture, and Chrome is not asked for one: %s", async (place) => {
    const at = (v: string): string => `/place?in=${encodeURIComponent(place)}&v=${v}`;
    const page = await visit(at("x"));
    const shots = await countShots();
    expect([why(await of(page, "#go")), await shots()]).toEqual(["typed", 0]);
    await page.close();
    // The same page with nothing typed in it has a picture.
    expect(why(await of(await visit(at("")), "#go"))).toBe("a picture");
  });

  it.each(["/pdf", "/extension"])("and so does a frame that nobody can look into (%s)", async (path) => {
    const page = await visit(path);
    expect([why(await of(page, "#go")), why(await of(page, "#go", { byPerson: true }))]).toEqual(["typed", "a picture"]);
  });

  it("or a page that gives no answer itself", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    // What Chrome says when the page goes away under the script.
    await (await background()).evaluate(`{ const { executeScript } = chrome.scripting; chrome.scripting.executeScript = async (...a) => { chrome.scripting.executeScript = executeScript; return (await executeScript(...a)).map((f) => (f.frameId === 0 ? { ...f, result: null } : f)); }; }`);
    expect(why(heard((await loupe(askFor("#go", false))) as Parameters<typeof heard>[0]))).toBe("typed");
  });

  it("asking changes nothing on the page, whatever the answer is", async () => {
    for (const path of ["/plain", "/plain?v=4111", `/place?in=${encodeURIComponent("a closed web component")}&v=x`]) {
      const page = await visit(path);
      await page.evaluate(() => {
        const seen: string[] = ((globalThis as unknown as { seen: string[] }).seen = []);
        new MutationObserver((all) => seen.push(...all.map((m) => m.type))).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        const { animate } = Element.prototype;
        Element.prototype.animate = function (...a) { return seen.push("animate"), animate.apply(this, a); };
        for (const type of ["focusin", "input", "change", "scroll", "animationstart"]) document.addEventListener(type, () => seen.push(type), true);
      });
      const looks = new Set<string>();
      let done = false;
      const asked = of(page, "#go").finally(() => (done = true));
      while (!done) looks.add(await page.$eval("#card, x-a", (el) => { const { clipPath, opacity, visibility } = getComputedStyle(el); return [clipPath, opacity, visibility, document.getAnimations().length].join(); }));
      await asked;
      expect([path, [...looks], await page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen)]).toEqual([path, ["none,1,visible,0"], []]);
      await page.close();
    }
  });
});

describe("the picture is what the screen shows", () => {
  it("of the element and a little around it, with what is typed when somebody asked for it", showsTheScreen);

  it("in the page's own colors, and without what loupe draws, while the color blindness preview is on", async () => {
    const page = await visit("/plain");
    const panel = await openPanel(context);
    await page.evaluate(() => (document.body.style.background = "rgb(204, 0, 0)"));
    await page.bringToFront();
    await panel.getByLabel("Color blindness preview").selectOption("protanopia");
    await panel.locator("#status", { hasText: "protanopia" }).waitFor();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    const popover = await Popover.of(page);
    await quota();
    // The outline is on the page by the time of the click.
    await page.mouse.move(400, 300);
    await page.mouse.click(400, 300);
    await popover.waitFor(/Copy for your agent/);
    const picture = await popover.picture();
    const { data } = read(picture!);
    const colors = new Set<string>();
    for (let i = 0; i < data.length; i += 4 * 97) colors.add([...data.subarray(i, i + 3)].map((v) => Math.round(v / 10)).join());
    expect([...colors]).toContain("20,0,0");
    expect([...colors].filter((c) => c === "23,18,7")).toEqual([]);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).filter)).toMatch(/loupe-color-vision/);
  });

  it("but not while the developer tools pretend another screen, because nobody knows where things are in it", async () => {
    const page = await visit("/plain");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 2, mobile: false });
    await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(2);
    expect([why(await of(page, "#go")), why(await of(page, "#go", { byPerson: true }))]).toEqual(["failed", "failed"]);
  });

  it("nor when the element is out of view", async () => {
    const page = await visit("/plain");
    await page.evaluate(() => (document.getElementById("go")!.style.cssText = "position:absolute;top:3000px"));
    expect([why(await of(page, "#go")), why(await of(page, "#go", { byPerson: true }))]).toEqual(["failed", "failed"]);
  });
});

describe("a frame without a page of its own does not stand in the way", () => {
  it.each(["/silent", "/half", "/nothing", "/blocked"])("on %s", async (path) => {
    expect(why(await of(await visit(path), "#go"))).toBe("a picture");
  });

  it("nor do frames that keep reloading, and they are in the picture", async () => {
    const page = await visit("/reloads");
    await giveTime(await background());
    const frame = (await page.locator("iframe").first().boundingBox())!;
    for (let i = 0; i < 4; i++) {
      const png = pictured(await of(page, "window"));
      expect([...png.data.subarray((Math.round(frame.y + 100) * png.width + Math.round(frame.x + 200)) * 4).subarray(0, 3)]).toEqual([255, 255, 255]);
    }
  });
});

// loupe's own time limit is not what this is about, and on a busy computer everything takes longer.
async function giveTime(worker: Worker): Promise<void> {
  onTestFinished(() => worker.evaluate("globalThis.asBefore?.()"));
  await worker.evaluate(`{ const { setTimeout } = globalThis;
    globalThis.setTimeout = (work, ms) => setTimeout(work, ms === 1000 ? 10_000 : ms);
    globalThis.asBefore = () => { globalThis.setTimeout = setTimeout; delete globalThis.asBefore; }; }`);
}

describe("something is typed while the picture is taken", () => {
  // At the very moment Chrome takes it, after loupe has asked.
  const typeMeanwhile = async (): Promise<void> =>
    (await background()).evaluate(() => {
      type Chrome = { tabs: { captureVisibleTab: (...a: unknown[]) => Promise<string>; query(q: object): Promise<Array<{ id: number }>> }; scripting: { executeScript(o: object): Promise<unknown> } };
      const { chrome } = globalThis as unknown as { chrome: Chrome };
      const take = chrome.tabs.captureVisibleTab;
      chrome.tabs.captureVisibleTab = async (...a) => {
        chrome.tabs.captureVisibleTab = take;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        // Until the letters are drawn. Otherwise the picture is now and then taken before that.
        const type = (): Promise<void> => {
          (document.querySelector("#card") as HTMLInputElement).value = "4111 1111";
          return new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn())));
        };
        await chrome.scripting.executeScript({ target: { tabId: tab!.id }, func: type });
        return take(...a);
      };
    });

  it("then there is none, unless the person asked for it", async () => {
    const page = await visit("/plain");
    const shots = await countShots();
    await typeMeanwhile();
    expect([why(await of(page, "#card")), await shots()]).toEqual(["typed", 1]);
    await page.fill("#card", "");
    await typeMeanwhile();
    expect(inks(pictured(await of(page, "#card", { byPerson: true })))).toBeGreaterThan(100);
  });

  it("and also when a field comes and goes all the time", async () => {
    const page = await visit("/plain");
    await page.evaluate(() => {
      let n = 0;
      const timer = setInterval(() => {
        document.getElementById("late")?.remove();
        document.body.insertAdjacentHTML("beforeend", `<input id="late" value="4111 ${n}">`);
        if (n++ > 400) clearInterval(timer);
      }, 5);
    });
    expect(why(await of(page, "#go"))).toBe("typed");
  });
});

describe("a pick does not depend on its picture", () => {
  const middle = async (page: Page): Promise<[number, number]> => {
    const box = (await page.locator("#go").boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const startPicking = async (page: Page): Promise<Popover> => {
    const panel = await openPanel(context);
    await page.bringToFront();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    return Popover.of(page);
  };

  it.each([
    ["/silent", /^(?!.*(took no picture|could not take))/],
    ["/half", /^(?!.*(took no picture|could not take))/],
    // One that is stuck cannot say that nothing is typed in it.
    ["/hangs", /Something is typed on this page, so loupe took no picture by itself/],
  ])("on a page with a frame that gives no answer (%s)", async (path, says) => {
    await quota();
    const page = await visit(path);
    const popover = await startPicking(page);
    const from = Date.now();
    await page.mouse.click(...(await middle(page)));
    expect(await popover.waitFor(/Copy for your agent/)).toMatch(says);
    expect(Date.now() - from).toBeLessThan(4000);
    expect(await popover.has("img")).toBe(path !== "/hangs");
    // Nobody has to answer for a picture that a person asked for.
    if (path === "/hangs") expect(why(await of(page, "#go", { byPerson: true }))).toBe("a picture");
  });

  it("while the page is zoomed in with two fingers there is none, because it would be of another part", async () => {
    const page = await visit("/plain");
    const popover = await startPicking(page);
    const cdp = await context.newCDPSession(page);
    const pickAt = async (scale: number): Promise<string> => {
      await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
      await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(scale);
      await quota();
      await page.mouse.click(10, 10);
      return popover.waitFor(/Copy for your agent/);
    };
    expect(await pickAt(2)).toMatch(/Chrome could not take a picture when this was picked/);
    await page.keyboard.press("Escape");
    expect(await pickAt(1)).not.toMatch(/took no picture|could not take/);
  });

  it("a picture that Chrome refused, because two came just before, is taken a moment later", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    const popover = await startPicking(page);
    await quota();
    expect(why(heard((await loupe(`${askFor("#go", false)}.then(() => ${askFor("#go", false)})`)) as Parameters<typeof heard>[0]))).toBe("a picture");
    await page.mouse.click(...(await middle(page)));
    await popover.waitFor(/Copy for your agent/);
    expect(await popover.has("img")).toBe(true);
  });

  it("picks that nobody waits for any more take no picture, and the last one does not wait for them", async () => {
    await quota();
    const page = await visit("/hangs");
    const popover = await startPicking(page);
    const go = await middle(page);
    for (let i = 0; i < 3; i++) await page.mouse.click(...go);
    const from = Date.now();
    await page.mouse.click(5, 300);
    await popover.waitFor(/html|body/);
    await popover.waitFor(/Copy for your agent/);
    expect(Date.now() - from).toBeLessThan(2500);
  });

  it("quick picks do not each take a picture", async () => {
    const page = await visit("/plain");
    const popover = await startPicking(page);
    await quota();
    const shots = await countShots();
    const go = await middle(page);
    for (let i = 0; i < 6; i++) await page.mouse.click(...go);
    await popover.waitFor(/Copy for your agent/);
    await wait(1500);
    // The last one, and at most two that were as good as taken.
    expect(await shots()).toBeLessThanOrEqual(3);
  });

  it("no picture is taken late when Chrome itself is slow", async () => {
    const page = await visit("/plain");
    const shots = await countShots(1300);
    expect(why(await of(page, "#go"))).toBe("failed");
    await wait(1800);
    expect(await shots()).toBe(0);
  });

  it("nothing happens any more once its time is up", async () => {
    const page = await visit("/hangs");
    const loupe = await scriptOf(page);
    const shots = await countShots();
    const from = Date.now();
    const all = (await loupe(`Promise.all([1, 2, 3].map(() => ${askFor("#go", false)}))`)) as Array<Parameters<typeof heard>[0]>;
    expect(all.map((one) => why(heard(one)))).toEqual(["typed", "typed", "typed"]);
    // Three at once take no longer than one.
    expect(Date.now() - from).toBeLessThan(1900);
    // Until long after the frame has woken up.
    await wait(6500);
    expect(await shots()).toBe(0);
  });

  // What can happen to the window at the very moment Chrome takes its picture. It runs in loupe's own background.
  it.each([
    ["its tab is dragged out of the window", `await chrome.windows.create({ tabId: mine }); await wait(150); return take(...a);`],
    ["its tab was dragged out just before", null],
    ["another tab comes to the front", `await chrome.tabs.update(other, { active: true }); await wait(150); return take(...a);`],
    ["another tab comes to the front for a moment", `await chrome.tabs.update(other, { active: true }); await wait(150); const image = await take(...a); await chrome.tabs.update(mine, { active: true }); await wait(200); return image;`],
  ])("there is no picture when %s, also when somebody asked for it", async (_name, script) => {
    const worker = await background();
    await giveTime(worker);
    for (const byPerson of [false, true]) {
      const other = await visit("/private");
      const page = await visit("/plain");
      await page.bringToFront();
      const loupe = await scriptOf(page);
      await quota();
      await worker.evaluate(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const all = await chrome.tabs.query({});
        const mine = all.find((t) => t.url.endsWith("/plain")).id, other = all.find((t) => t.url.endsWith("/private")).id;
        const { captureVisibleTab: take, query } = chrome.tabs;
        globalThis.taken = 0;
        chrome.tabs.captureVisibleTab = async (...a) => { taken++; chrome.tabs.captureVisibleTab = take; ${script ?? "return take(...a);"} };
        ${script ? "" : `chrome.tabs.query = async (...a) => { chrome.tabs.query = query; await chrome.windows.create({ tabId: mine }); await wait(150); return query(...a); };`}
      })()`);
      expect([byPerson, why(heard((await loupe(askFor("#go", byPerson))) as Parameters<typeof heard>[0])), await worker.evaluate("taken")]).toEqual([byPerson, "failed", script ? 1 : 0]);
      // The next one is a picture of the right tab again.
      await page.bringToFront();
      await fitWindow(page);
      expect(inks(pictured(await of(page, "window")))).toBe(0);
      await page.close();
      await other.close();
    }
  });
});

// One browser at a time, so this one comes last and the other is closed first.
describe("on a screen with two pixels for each of the page's", () => {
  beforeAll(async () => {
    await context.close();
    context = await openBrowser(1, 2);
  });
  it("the picture is what the screen shows", showsTheScreen);
  it("also when the browser is zoomed, and things start at a part of a pixel", async () => {
    const worker = await background();
    const zoom = (by: number) => worker.evaluate((by) => (globalThis as unknown as { chrome: { tabs: { setZoom(by: number): Promise<void> } } }).chrome.tabs.setZoom(by), by);
    await (await visit("/plain")).bringToFront();
    await zoom(1.1);
    onTestFinished(() => zoom(1));
    await showsTheScreen();
  });
});
