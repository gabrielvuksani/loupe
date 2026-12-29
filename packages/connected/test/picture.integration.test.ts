import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ServerResponse } from "node:http";
import type { BrowserContext, Page } from "playwright";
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
};
const CSS = `
  body{margin:0} .row{position:absolute;width:320px;height:46px;overflow:hidden}
  .slow{transition:all .6s} @keyframes paint{from,to{color:#c00;-webkit-text-fill-color:#c00;text-shadow:0 0 0 #c00}}
  .chosen::selection{color:#c00;-webkit-text-fill-color:#c00;background:#ff0;text-shadow:1px 1px #00c}
  .when::-webkit-datetime-edit,.when::-webkit-datetime-edit-fields-wrapper,.when::-webkit-datetime-edit-text{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}
  .first::first-line{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}`;

const VALUES = [
  { v: "4111 1111", n: "4111", d: "2026-12-29", t: "11:41" },
  { v: "WQ", n: "7", d: "1987-03-05", t: "08:20" },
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
    const chosen = document.getElementById(location.hash.slice(1));
    if (chosen) { chosen.focus(); chosen.select ? chosen.select() : getSelection().selectAllChildren(chosen); }
  </script>`;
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
      // A web component whose field nothing but its own style decides about.
      case "/insists": return html(`<!doctype html>${typed}${button}<x-pay></x-pay><script>document.querySelector("x-pay").attachShadow({ mode: "closed" }).innerHTML = '<input value="4111 1111" style="opacity:1 !important">'</script>`);
      case "/busy": return html(`<!doctype html><p>busy</p><script>setTimeout(() => { for (const end = Date.now() + 6000; Date.now() < end; ); }, 300)</script>`);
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
  await wait(700);
  return page;
}

const ASK = `chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 990, height: 700 }, dpr: 1 }).then((r) => r.ok?.image ?? "")`;
const read = (picture: string): PNG => PNG.sync.read(Buffer.from(picture.split(",")[1]!, "base64"));

// The rows of the page above that differ between two pictures.
function different(a: PNG, b: PNG): string[] {
  return Object.keys(PAINTED).filter((_, i) => {
    const [left, top] = [(i % 3) * 330, Math.floor(i / 3) * 50];
    for (let y = top; y < top + 46; y++) {
      const [from, to] = [(y * a.width + left) * 4, (y * a.width + left + 320) * 4];
      if (!a.data.subarray(from, to).equals(b.data.subarray(from, to))) return true;
    }
    return false;
  });
}

describe("what a person typed is not in the picture", () => {
  // If the picture is the same whatever was typed, it says nothing about what was typed.
  it.each(["", "#input", "#editor"])("however the page paints it %s", async (chosen) => {
    const [seen, taken]: [PNG[], PNG[]] = [[], []];
    for (const which of [0, 1]) {
      const page = await visit(`/painted?which=${which}${chosen}`);
      seen.push(PNG.sync.read(await page.screenshot({ caret: "initial" })));
      const loupe = await scriptOf(page);
      await quota();
      taken.push(read((await loupe(ASK)) as string));
      await wait(700);
      expect(different(seen[which]!, PNG.sync.read(await page.screenshot({ caret: "initial" })))).toEqual([]);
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
    expect(await loupe(`${ASK}.then(() => getComputedStyle(document.querySelector("#card")).webkitTextFillColor)`)).toBe("rgb(204, 0, 0)");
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

  it("there is no picture when something typed could still be seen in it", async () => {
    const page = await visit("/insists");
    await quota();
    expect(await (await scriptOf(page))(ASK)).toBe("");
    await page.close();
  });

  it("what was typed shows again when Chrome ends loupe's background halfway", async () => {
    const panel = await openPanel(context);
    const page = await visit("/hangs");
    const fill = (): Promise<string> => page.$eval("#card", (el) => getComputedStyle(el).webkitTextFillColor);
    const loupe = await scriptOf(page);
    // The frame keeps the picture waiting. Meanwhile the background goes away, as Chrome may decide.
    await loupe(`void (globalThis.asked = ${ASK}.catch((e) => "ended: " + e))`);
    await wait(150);
    const cdp = await context.newCDPSession(panel);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    expect(await loupe("globalThis.asked")).toMatch(/^ended/);
    expect(await fill()).toBe("rgba(0, 0, 0, 0)");
    // What loupe's script in the page asks for then.
    await loupe(`chrome.runtime.sendMessage({ type: "uncover" })`);
    expect(await fill()).toBe("rgb(204, 0, 0)");
    await panel.close();
    await page.close();
  });
});
