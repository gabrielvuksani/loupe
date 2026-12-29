import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import type { BrowserContext, Frame, Page } from "playwright";
import { PNG } from "pngjs";
import { openBrowser, openPanel, Popover, scriptOf } from "./helpers/extension";
import { serve, type Site } from "./helpers/serve";

// What a page can do to a field that holds typed text. {v} is what was typed.
const BOX = "font:26px Arial;width:300px;height:40px;box-sizing:border-box;margin:0;border:1px solid #888;overflow:hidden;";
const field = (style: string, extra = ""): string => `<input ${extra} style="${BOX}${style}" value="{v}">`;
const editor = (style: string, inside = "{v}", extra = ""): string => `<div contenteditable="true" ${extra} style="${BOX}${style}">${inside}</div>`;
const PAINTED: Record<string, string> = {
  plain: field("color:#c00"),
  "every change animated": field("color:#c00", `class="slow"`),
  "a shadow for the letters": field("color:transparent;text-shadow:0 0 0 #c00"),
  "a shadow beside them": field("text-shadow:2px 2px 0 #00c"),
  "an outline": field("-webkit-text-stroke:1px #c00"),
  "a gradient cut to the letters": field("background:linear-gradient(90deg,#c00,#00c);-webkit-background-clip:text;-webkit-text-fill-color:transparent"),
  "a style nothing should win from": field("-webkit-text-fill-color:#c00 !important;color:#c00 !important;text-shadow:1px 1px #0a0 !important"),
  "an animation": field("animation:paint 9s infinite"),
  "a color for selected text": field("", `class="chosen" id="input"`),
  "a password shown as text": field("color:#c00", `type="text" autocomplete="current-password"`),
  number: `<input type="number" style="${BOX}color:#c00;text-shadow:1px 1px #00c" value="{n}">`,
  "a date": `<input type="date" class="when" style="${BOX}" value="{d}">`,
  "a time": `<input type="time" class="when" style="${BOX}" value="{t}">`,
  "a text area": `<textarea class="slow" style="${BOX}color:#c00;text-shadow:1px 1px #00c">{v}</textarea>`,
  "an editor": editor("color:#c00;text-shadow:1px 1px #00c"),
  "bold in an editor": editor("", `<b class="slow" style="color:#c00;text-shadow:1px 1px #00c">{v}</b>`),
  "the first line of an editor": editor("", "{v}", `class="first"`),
  "selected text in an editor": editor("", "{v}", `class="chosen" id="editor"`),
  "a drawing in an editor": editor("", `<svg width="280" height="36"><text y="28" font-size="26" fill="#c00">{v}</text></svg>`),
  "an editor that insists on showing": editor("", `<b style="visibility:visible !important;opacity:1 !important;color:#c00">{v}</b>`),
  "a web component": `<x-open></x-open>`,
  "a closed web component": `<x-closed></x-closed>`,
  "a web component that animates": `<x-open class="slow"></x-open>`,
  "a web component with a style nothing should win from": `<x-closed class="hard"></x-closed>`,
  "an editor in a web component": `<x-open class="editor"></x-open>`,
  "a frame": `<iframe src="/framed?v={v}" style="width:300px;height:40px;border:0"></iframe>`,
  "a frame from another site": `<iframe src="{other}/framed?v={v}" style="width:300px;height:40px;border:0"></iframe>`,
  "a page that is an editor": `<iframe src="/designed?v={v}" style="width:300px;height:40px;border:0"></iframe>`,
  "a line under it": field("text-decoration:underline"),
  "marks for spelling": field("text-decoration:wavy underline 3px #f0f"),
  "marks above the letters": field("text-emphasis:filled dot #c00"),
  "a strong color for selected text": field("", `class="strong" id="strong"`),
  "a mirror image": `<div style="-webkit-box-reflect:below -20px">${field("height:24px;font-size:18px")}</div>`,
  "a glow": field("background:none;border:6px solid #ccc;filter:drop-shadow(0 0 4px #00f)"),
  "a blur around it": `<div style="filter:blur(2px)">${field("")}</div>`,
  "glass over it": `<div style="position:relative">${field("")}<div style="position:absolute;inset:0;backdrop-filter:blur(2px)"></div></div>`,
  "a text area that lets text out": `<textarea style="${BOX}border:9px solid #ccc;overflow:clip;overflow-clip-margin:20px">{v} {v} {v}</textarea>`,
  "an editor that lets text out": editor("width:60px;overflow:visible;white-space:nowrap"),
  "an editor in a sentence": `<p style="margin:0;font:18px Arial">Dear <span contenteditable="true" style="color:#c00">{v}</span></p>`,
  "a style that keeps it from fading": `<style>#keep{opacity:1!important;visibility:visible!important}</style>${field("", `id="keep"`)}`,
  "a part of a date": `<input type="date" class="part" data-type="{p}" style="${BOX}">`,
  "a number that is none": `<input type="number" class="part" data-type="{n}e" style="${BOX}">`,
  "a chosen file": `<input type="file" style="${BOX}">`,
  // The way many code fields are made: the letters are in an element behind or over a clear field.
  "words in colors behind a clear field": `<div style="position:relative"><pre style="position:absolute;inset:0;margin:0;font:26px Arial;pointer-events:none"><b style="color:#c00">{v}</b><br></pre><textarea style="${BOX}position:relative;color:transparent;background:none">{v}</textarea></div>`,
};
const CSS = `
  body{margin:0} .row{position:absolute;width:320px;height:46px;overflow:hidden}
  .slow{transition:all .6s} @keyframes paint{from,to{color:#c00;-webkit-text-fill-color:#c00;text-shadow:0 0 0 #c00}}
  .strong::selection{background:#ff0 !important} #strong::selection{color:#c00 !important;background:#ff0 !important}
  .chosen::selection{color:#c00;-webkit-text-fill-color:#c00;background:#ff0;text-shadow:1px 1px #00c}
  .when::-webkit-datetime-edit,.when::-webkit-datetime-edit-fields-wrapper,.when::-webkit-datetime-edit-text{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}
  .first::first-line{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}`;

const VALUES = [
  { v: "4111 1111", n: "4111", d: "2026-12-29", t: "11:41", p: "41" },
  { v: "WQ", n: "7", d: "1987-03-05", t: "08:20", p: "7" },
];
function painted(which: number, other: string): string {
  const fill = (html: string): string => Object.entries({ ...VALUES[which]!, other }).reduce((s, [k, value]) => s.replaceAll(`{${k}}`, value), html);
  const rows = Object.values(PAINTED).map((html, i) => `<div class="row" style="left:${(i % 3) * 330}px;top:${Math.floor(i / 3) * 50}px">${fill(html)}</div>`);
  return `<!doctype html><meta charset="utf-8"><style>${CSS}</style>${rows.join("")}<script>
    for (const mode of ["open", "closed"]) for (const host of document.querySelectorAll("x-" + mode)) {
      const hard = host.className === "hard" ? "color:#c00 !important;-webkit-text-fill-color:#c00 !important" : "color:#c00";
      host.attachShadow({ mode }).innerHTML = "<style>.slow{transition:all .6s}</style>" + (host.className === "editor"
        ? '<div contenteditable="true" style="${BOX}color:#c00">${VALUES[which]!.v}</div>'
        : '<input class="' + host.className + '" style="${BOX}text-shadow:1px 1px #00c;' + hard + '" value="${VALUES[which]!.v}">');
    }
    function choose() {
      document.activeElement.blur();
      const chosen = document.getElementById(location.hash.slice(1));
      if (chosen) { chosen.focus(); chosen.select ? chosen.select() : getSelection().selectAllChildren(chosen); }
    }
  </script>`;
}
// What only a person can do to a field.
async function byHand(page: Page, which: number): Promise<void> {
  for (const part of await page.locator(".part").all()) {
    await part.focus();
    await page.keyboard.type((await part.getAttribute("data-type"))!);
  }
  await page.setInputFiles("[type=file]", { name: `${VALUES[which]!.v}.txt`, mimeType: "text/plain", buffer: Buffer.from("x") });
  await page.evaluate("choose()");
  await wait(300); // until it has been drawn
}
const framed = (v: string): string => `<!doctype html><style>${CSS}</style><input class="slow" style="${BOX}color:#c00;text-shadow:1px 1px #00c" value="${v}">`;

// A page that is stuck should fail here, not hold up the rest.
vi.setConfig({ testTimeout: 40_000 });

let site: Site;
let context: BrowserContext;
const waiting = new Set<ServerResponse>();
const typed = `<input id="card" style="font-size:26px;color:#c00" value="4111 1111">`;
const button = `<button id="go" style="padding:20px">Go</button>`;

beforeAll(async () => {
  site = await serve((req, res) => {
    const url = new URL(req.url!, "http://x");
    const other = `http://localhost:${new URL(site.url).port}`;
    const html = (body: string): void => void res.writeHead(200, { "content-type": "text/html" }).end(body);
    switch (url.pathname) {
      case "/painted": return html(painted(Number(url.searchParams.get("which")), other));
      case "/framed": return html(framed(url.searchParams.get("v")!));
      case "/designed": return html(`<!doctype html><body style="font:26px Arial;color:#c00;margin:0">${url.searchParams.get("v")}<script>document.designMode="on"</script>`);
      case "/plain": return html(`<!doctype html>${typed}${button}`);
      case "/silent": return html(`<!doctype html>${typed}${button}<iframe src="/never"></iframe>`);
      case "/half": return html(`<!doctype html>${typed}${button}<iframe src="/never-ends"></iframe>`);
      // From another site, so that it has a process of its own to block.
      case "/hangs": return html(`<!doctype html>${typed}${button}<iframe src="${other}/busy"></iframe>`);
      // Advertising often does this.
      case "/reloads": return html(`<!doctype html>${typed}${button}${`<iframe src="/again"></iframe>`.repeat(3)}`);
      case "/again": return html(`<!doctype html><p>ad</p><script>setTimeout(() => location.reload(), 40)</script>`);
      // Typed text that loupe cannot hide: nothing but its own style decides about it, it has no box to
      // hide, or it is drawn apart from what it is in.
      case "/insists": return html(`<!doctype html>${typed}${button}<x-pay></x-pay><script>document.querySelector("x-pay").attachShadow({ mode: "closed" }).innerHTML = '<input value="4111 1111" style="clip-path:none !important">'</script>`);
      case "/boxless": return html(`<!doctype html>${typed}${button}<div contenteditable="true" style="display:contents">4111 1111</div>`);
      case "/on-top": return html(`<!doctype html>${typed}${button}<div contenteditable="true">4111 1111<div popover id="note">4111 1111</div></div><script>document.getElementById("note").showPopover()</script>`);
      case "/framed-insists": return html(`<!doctype html>${typed}${button}<iframe src="${other}/insists"></iframe>`);
      // Filled in, and not to be seen. Many sites keep their sign-in form like this.
      case "/unseen": return html(`<!doctype html>${typed}${button}<form style="display:none"><input value="jane@site.test"></form><input type="hidden" value="tok"><div style="content-visibility:hidden"><input value="x"></div>`);
      case "/form": return html(`<!doctype html><style>input,textarea{display:block;margin:10px;width:300px;height:40px;box-sizing:border-box;border:4px solid #0a0;background:#fff}</style><div id="box" style="width:340px"><input id="full" value="Jane Doe"><input id="empty" placeholder="City"><input id="filled-in"><input type="checkbox" checked><input type="range"><button id="go">Go</button></div><nav id="next" style="position:absolute;left:500px;top:20px;width:200px;height:60px;background:#0a0">Jane Doe and others</nav>`);
      case "/busy": return html(`<!doctype html><input id="card" value="4111"><script>setTimeout(() => { for (const end = Date.now() + 6000; Date.now() < end; ); }, 300)</script>`);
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

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
// Chrome takes two pictures a second.
const quota = (): Promise<void> => wait(1100);

async function visit(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(site.url + path, { waitUntil: "commit" });
  await page.locator("input").first().waitFor();
  // Its frame shares a process with the one of the test before, which can still be busy.
  if (path === "/hangs") await expect.poll(() => page.frames().some((f) => f.url().endsWith("/busy")), { timeout: 10_000 }).toBe(true);
  await wait(700);
  return page;
}

const ASK = `chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 990, height: 790 }, dpr: 1 }).then((r) => r.ok?.image ?? "")`;
const read = (picture: string): PNG => PNG.sync.read(Buffer.from(picture.split(",")[1]!, "base64"));

// The rows of the page above that differ between two pictures, by more than `step` in any color.
function different(a: PNG, b: PNG, step = 0): string[] {
  return Object.keys(PAINTED).filter((_, i) => {
    const [left, top] = [(i % 3) * 330, Math.floor(i / 3) * 50];
    for (let y = top; y < top + 46; y++) {
      const [from, to] = [(y * a.width + left) * 4, (y * a.width + left + 320) * 4];
      for (let i = from; i < to; i++) if (Math.abs(a.data[i]! - b.data[i]!) > step) return true;
    }
    return false;
  });
}

describe("what a person typed is not in the picture", () => {
  // If the picture is the same whatever was typed, it says nothing about what was typed.
  it.each(["", "#input", "#editor", "#strong"])("however the page paints it %s", async (chosen) => {
    const [seen, taken]: [PNG[], PNG[]] = [[], []];
    for (const which of [0, 1]) {
      const page = await visit(`/painted?which=${which}${chosen}`);
      await byHand(page, which);
      const now = async (): Promise<PNG> => PNG.sync.read(await page.screenshot({ caret: "initial" }));
      seen.push(await now());
      const loupe = await scriptOf(page);
      await quota();
      taken.push(read((await loupe(ASK)) as string));
      await wait(700);
      // Chrome rounds a color a little differently when it draws the corner of a focus ring again.
      expect(different(seen[which]!, await now(), 1)).toEqual([]);
      await page.close();
    }
    // On the page itself every one of them shows what was typed.
    expect(different(seen[0]!, seen[1]!)).toEqual(Object.keys(PAINTED));
    expect(different(taken[0]!, taken[1]!)).toEqual([]);
  });
});

describe("a pick does not depend on its picture", () => {
  const reds = async (page: Page): Promise<number> => {
    const { data } = PNG.sync.read(await page.locator("#card").screenshot({ timeout: 3000 }));
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! > 150 && data[i + 1]! < 90 && data[i + 2]! < 90) n++;
    return n;
  };
  async function pickOn(path: string): Promise<{ page: Page; picture: boolean; ms: number }> {
    const page = await visit(path);
    const panel = await openPanel(context);
    await page.bringToFront();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    const popover = await Popover.of(page);
    const from = Date.now();
    await page.mouse.click(...(await middle(page)));
    await popover.waitFor(/Copy for your agent/);
    const ms = Date.now() - from;
    const picture = await popover.has("img");
    await panel.close();
    return { page, picture, ms };
  }
  const middle = async (page: Page): Promise<[number, number]> => {
    const box = (await page.locator("#go").boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2];
  };

  it.each(["/silent", "/half", "/hangs"])("on a page with a frame that gives no answer (%s), and the typing is there again", async (path) => {
    await quota();
    const { page, picture, ms } = await pickOn(path);
    expect(ms).toBeLessThan(4000);
    // A frame that never loads costs nothing. One that is stuck costs the picture.
    expect(picture).toBe(path !== "/hangs");
    await expect.poll(() => reds(page), { timeout: 4000 }).toBeGreaterThan(100);
    // Another tab is not held up either.
    const other = await pickOn("/plain");
    expect(other.ms).toBeLessThan(4000);
    await page.close();
    await other.page.close();
  });

  it("a picture that Chrome refused, because two came just before, is taken a moment later", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    const panel = await openPanel(context);
    await page.bringToFront();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    const popover = await Popover.of(page);
    expect(((await loupe(`${ASK}.then(() => ${ASK})`)) as string).length).toBeGreaterThan(100);
    await page.mouse.click(...(await middle(page)));
    await popover.waitFor(/Copy for your agent/);
    expect(await popover.has("img")).toBe(true);
    await panel.close();
    await page.close();
  });

  it("the page looks as before by the time the check starts", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    expect(await loupe(`${ASK}.then((image) => [image.length > 100, getComputedStyle(document.querySelector("#card")).clipPath, document.getAnimations().length].join())`)).toBe("true,none,0");
    await page.close();
  });

  it("frames that keep reloading do not cost the picture", async () => {
    const page = await visit("/reloads");
    const loupe = await scriptOf(page);
    let taken = 0;
    for (let i = 0; i < 4; i++) {
      await quota();
      if (await loupe(ASK)) taken++;
    }
    expect(taken).toBe(4);
    await page.close();
  });

  it.each(["/insists", "/boxless", "/on-top", "/framed-insists"])("there is no picture when something typed could still be seen in it (%s)", async (path) => {
    const page = await visit(path);
    await quota();
    expect(await (await scriptOf(page))(ASK)).toBe("");
    await page.close();
  });

  it("filled fields that nobody sees do not cost the picture", async () => {
    const page = await visit("/unseen");
    await quota();
    expect(((await (await scriptOf(page))(ASK)) as string).length).toBeGreaterThan(100);
    await page.close();
  });

  it("there is no picture when something is filled in while it is taken", async () => {
    const page = await visit("/form");
    const loupe = await scriptOf(page);
    await quota();
    // Again and again, so that it also happens after loupe has looked.
    await page.evaluate(() => {
      let n = 0;
      const timer = setInterval(() => {
        document.getElementById("late")?.remove();
        document.body.insertAdjacentHTML("beforeend", `<input id="late" value="4111 ${n}">`);
        if (n++ > 400) clearInterval(timer);
      }, 5);
    });
    expect(await loupe(ASK)).toBe("");
    await page.close();
  });

  it("what was typed shows again when Chrome ends loupe's background halfway", async () => {
    const panel = await openPanel(context);
    const page = await visit("/hangs");
    const fill = (): Promise<string> => page.$eval("#card", (el) => getComputedStyle(el).clipPath);
    const loupe = await scriptOf(page);
    // The frame keeps the picture waiting. Meanwhile the background goes away, as Chrome may decide.
    await loupe(`void (globalThis.asked = ${ASK}.catch((e) => "ended: " + e))`);
    await wait(150);
    const cdp = await context.newCDPSession(panel);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    expect(await loupe("globalThis.asked")).toMatch(/^ended/);
    expect(await fill()).toBe("inset(50%)");
    // What loupe's script in the page asks for then.
    await loupe(`chrome.runtime.sendMessage({ type: "no-picture" })`);
    expect(await fill()).toBe("none");
    await panel.close();
    await page.close();
  });

  it("there is no picture when something is filled in at the very moment it is taken", async () => {
    const page = await visit("/form");
    const loupe = await scriptOf(page);
    await quota();
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    // Just before Chrome takes it, and after loupe has made sure that everything is hidden.
    await worker.evaluate(() => {
      type Chrome = { tabs: { captureVisibleTab: (...a: unknown[]) => Promise<string>; query(q: object): Promise<Array<{ id: number }>> }; scripting: { executeScript(o: object): Promise<unknown> } };
      const { chrome } = globalThis as unknown as { chrome: Chrome };
      const take = chrome.tabs.captureVisibleTab;
      chrome.tabs.captureVisibleTab = async (...a) => {
        chrome.tabs.captureVisibleTab = take;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.scripting.executeScript({ target: { tabId: tab!.id }, func: () => ((document.querySelector("#empty") as HTMLInputElement).value = "4111 1111") });
        return take(...a);
      };
    });
    expect(await loupe(ASK)).toBe("");
    await quota();
    // Filled in before, it is hidden like the others.
    expect(((await loupe(ASK)) as string).length).toBeGreaterThan(100);
    await page.close();
  });

  it("picks that nobody waits for any more take no picture, and the last one does not wait for them", async () => {
    await quota();
    const page = await visit("/hangs");
    const panel = await openPanel(context);
    await page.bringToFront();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    const popover = await Popover.of(page);
    const go = await middle(page);
    for (let i = 0; i < 3; i++) await page.mouse.click(...go);
    const from = Date.now();
    await page.mouse.click(5, 5 + (await page.locator("#card").boundingBox())!.y);
    await popover.waitFor(/#card|html|body/);
    await popover.waitFor(/Copy for your agent/);
    expect(Date.now() - from).toBeLessThan(2500);
    await panel.close();
    await page.close();
  });

  // Counts the pictures Chrome is asked for, in loupe's own background. `slow` makes it take that long
  // to say which tab is on screen, which loupe asks just before.
  async function countShots(slow = 0): Promise<() => Promise<number>> {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    type Scope = { shots: number; before?: () => void; chrome: { tabs: Record<"captureVisibleTab" | "get", (...a: unknown[]) => Promise<unknown>> } };
    await worker.evaluate((ms) => {
      const scope = globalThis as unknown as Scope;
      scope.before?.();
      const { captureVisibleTab, get } = scope.chrome.tabs;
      scope.before = () => Object.assign(scope.chrome.tabs, { captureVisibleTab, get });
      scope.shots = 0;
      scope.chrome.tabs.captureVisibleTab = (...a) => (scope.shots++, captureVisibleTab(...a));
      if (ms) scope.chrome.tabs.get = async (...a) => (await new Promise((r) => setTimeout(r, ms)), get(...a));
    }, slow);
    return () => worker.evaluate(() => { const scope = globalThis as unknown as Scope; scope.before?.(); return scope.shots; });
  }

  it("quick picks do not each take a picture", async () => {
    const page = await visit("/form");
    const panel = await openPanel(context);
    await page.bringToFront();
    await panel.getByRole("button", { name: "Inspect element" }).click();
    await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
    await quota();
    const shots = await countShots();
    const go = await middle(page);
    for (let i = 0; i < 6; i++) await page.mouse.click(...go);
    await (await Popover.of(page)).waitFor(/Copy for your agent/);
    await wait(1500);
    // The last one, and at most one that was as good as taken.
    expect(await shots()).toBeLessThanOrEqual(3);
    await panel.close();
    await page.close();
  });

  it("no picture is taken late when Chrome itself is slow", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    const shots = await countShots(1300);
    expect(await loupe(ASK)).toBe("");
    await wait(1800);
    expect(await shots()).toBe(0);
    await page.close();
  });

  it("nothing happens any more once its time is up", async () => {
    const page = await visit("/hangs");
    const loupe = await scriptOf(page);
    await quota();
    const shots = await countShots();
    const from = Date.now();
    const asked = loupe(`Promise.all([1, 2, 3].map(() => ${ASK})).then(String)`);
    expect(await asked).toBe(",,");
    // Three at once take no longer than one.
    expect(Date.now() - from).toBeLessThan(1900);
    // Until long after the frame has woken up, in the page and in the frame.
    const until = Date.now() + 6500;
    const looks = async (within: Page | Frame): Promise<Set<string>> => {
      const seen = new Set<string>();
      for (; Date.now() < until; await wait(60)) seen.add(await within.$eval("#card", (el) => getComputedStyle(el).clipPath));
      return seen;
    };
    const frame = page.frames().find((f) => f.url().endsWith("/busy"))!;
    expect(await Promise.all([looks(page), looks(frame)])).toEqual([new Set(["none"]), new Set(["none"])]);
    expect(await shots()).toBe(0);
    await page.close();
  });
});

describe("what the picture does show", () => {
  const colors = (png: PNG, box: { x: number; y: number; width: number; height: number }): number => {
    let green = 0;
    for (let y = Math.ceil(box.y); y < box.y + box.height; y++) for (let x = Math.ceil(box.x); x < box.x + box.width; x++) {
      const i = (y * png.width + x) * 4;
      if (png.data[i]! < 40 && Math.abs(png.data[i + 1]! - 170) < 20 && png.data[i + 2]! < 40) green++;
    }
    return green;
  };

  it("empty fields, checkboxes and sliders as they are, and an empty space for a filled field, with a word about it", async () => {
    const page = await visit("/form");
    // A password Chrome filled in looks empty to a script until somebody touches the page.
    const cdp = await context.newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#filled-in" });
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["autofill"] });
    const loupe = await scriptOf(page);
    await quota();
    const reply = (await loupe(`chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 990, height: 790 }, dpr: 1 })`)) as { ok: { image: string; fieldsLeftOut: boolean } };
    expect(reply.ok.fieldsLeftOut).toBe(true);
    const png = read(reply.ok.image);
    const seen = PNG.sync.read(await page.screenshot());
    const boxes = await page.$$eval("#full, #empty, #filled-in", (els) => els.map((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; }));
    expect(boxes.map((box) => colors(seen, box) > 1000)).toEqual([true, true, true]);
    expect(boxes.map((box) => colors(png, box) > 1000)).toEqual([false, true, false]);
    // What only mentions the same words is the page's own.
    expect(colors(png, { x: 510, y: 60, width: 100, height: 15 })).toBeGreaterThan(1000);
    // Everything below the fields is the same, to the last pixel.
    const below = Math.ceil(boxes[2]!.y + boxes[2]!.height) * png.width * 4;
    expect(png.data.subarray(below, 700 * png.width * 4).equals(seen.data.subarray(below, 700 * png.width * 4))).toBe(true);
    // Not a word about a filled field that is not in the picture.
    await quota();
    const button = (await page.locator("#go").boundingBox())!;
    const small = (await loupe(`chrome.runtime.sendMessage({ type: "picture", rect: { left: ${button.x}, top: ${button.y}, width: ${button.width}, height: ${button.height} }, dpr: 1 })`)) as { ok: { image: string; fieldsLeftOut: boolean } };
    expect([small.ok.image.length > 100, small.ok.fieldsLeftOut]).toEqual([true, false]);
    await page.close();
  });

  it("the page in its own colors while the color blindness preview is on", async () => {
    const page = await visit("/plain");
    const panel = await openPanel(context);
    await page.evaluate(() => (document.body.style.background = "rgb(204, 0, 0)"));
    await page.bringToFront();
    await panel.getByLabel("Color blindness preview").selectOption("protanopia");
    await panel.locator("#status", { hasText: "protanopia" }).waitFor();
    await quota();
    const png = read((await (await scriptOf(page))(ASK)) as string);
    expect([...png.data.subarray(0, 3)].map((v) => Math.round(v / 10))).toEqual([20, 0, 0]);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).filter)).toMatch(/loupe-color-vision/);
    await panel.close();
    await page.close();
  });
});
