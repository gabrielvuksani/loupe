import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import type { Cover, CoverOptions } from "../../extension/entrypoints/lib/cover";
import { areSame, showsAny, type Area } from "../../extension/entrypoints/lib/area";
import { boxInCrop } from "../../extension/entrypoints/lib/crop";
import { random } from "./helpers/random";

// The function that hides what somebody typed, called directly. Some of the pages are put together at random,
// with a fixed seed, so it is the same pages every time. Two things have to be true. The picture is the same
// whatever was typed, so it says nothing about that. And everything else in it is as it was on the page.
declare const __cover: (options: CoverOptions) => Promise<Cover | false>;
declare const __roots: WeakMap<Element, ShadowRoot>;

const SEED = Number(process.env["SEED"] ?? 1);
const PAGES = Number(process.env["PAGES"] ?? 250);
const SIZE = { width: 420, height: 260 };
const AREA: Area = { left: 0, top: 0, right: SIZE.width, bottom: SIZE.height };

// What Chrome gives an extension, and a page does not have: a look into closed web components.
const CLOSED_ROOTS = `
  globalThis.__roots = new WeakMap();
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function (init) { const root = attachShadow.call(this, init); __roots.set(this, root); return root; };
  globalThis.chrome = { dom: { openOrClosedShadowRoot: (el) => __roots.get(el) ?? null } };`;
const COVER = buildSync({ stdin: { contents: `import { coverTyped } from "./lib/cover"; Object.assign(globalThis, { __cover: coverTyped });`, resolveDir: fileURLToPath(new URL("../../extension/entrypoints", import.meta.url)), loader: "ts" }, bundle: true, format: "iife", write: false }).outputFiles[0]!.text;

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: SIZE });
  await page.addInitScript(CLOSED_ROOTS);
});
afterAll(() => browser?.close());

// Fills the shadow roots, the canvases and what else only a script can do.
function setUp(): void {
  const all = (within: Document | ShadowRoot): Element[] => [...within.querySelectorAll("*")].flatMap((el) => [el, ...(__roots.get(el) ? all(__roots.get(el)!) : [])]);
  for (let hosts = all(document).filter((el) => el.matches("x-open, x-closed") && !__roots.has(el)); hosts.length; hosts = all(document).filter((el) => el.matches("x-open, x-closed") && !__roots.has(el))) {
    for (const host of hosts) {
      const template = host.querySelector(":scope > template") as HTMLTemplateElement;
      template.remove();
      host.attachShadow({ mode: host.localName === "x-open" ? "open" : "closed" }).append(template.content);
    }
  }
  for (const canvas of all(document).filter((el) => el.matches("canvas"))) {
    const pen = (canvas as HTMLCanvasElement).getContext("2d")!;
    pen.font = "26px monospace";
    pen.fillStyle = "#c00";
    pen.fillText(canvas.getAttribute("data-text")!, 4, 30);
  }
}
async function show(html: string): Promise<void> {
  if (page.url() === "about:blank") await page.goto("data:text/html,<p>x");
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box} body{margin:0;font:26px/36px monospace;background:#fff} .after::after{content:attr(data-text)} .before::before{content:"Code: " attr(data-text)}</style><body>${html}`);
  await page.evaluate(`${COVER};(${setUp})()`);
}
const shoot = async (): Promise<PNG> => PNG.sync.read(await page.screenshot({ animations: "allow", caret: "initial" }));
// The picture loupe would take of the whole window, or null when it takes none. The background puts it together
// the same way.
const GRAY = [138, 143, 152] as const;
let said: Cover | false;
async function picture(area = AREA, picked = area): Promise<PNG | null> {
  const ask = (hide: boolean) => page.evaluate(([hide, area, picked]) => __cover({ hide, until: Date.now() + 60_000, grace: 60_000, area, picked }), [hide, area, picked] as const);
  try {
    said = await ask(true);
    if (!said || !said.isTop || !showsAny(said.rest)) return null;
    const { fields } = said;
    const taken = await shoot();
    said = await ask(false);
    if (!said || !said.isTop || !areSame(fields, said.fields)) return null;
    for (const box of fields) {
      const { left, top, width, height } = boxInCrop(box, 1, { sx: 0, sy: 0, sw: SIZE.width, sh: SIZE.height });
      for (let y = Math.max(0, top); y < Math.min(SIZE.height, top + height); y++) for (let x = Math.max(0, left); x < Math.min(SIZE.width, left + width); x++) taken.data.set(GRAY, (y * SIZE.width + x) * 4);
    }
    return taken;
  } finally {
    await page.evaluate("globalThis.__loupeUncover?.()");
  }
}
// Where an element is, with everything in it, also in web components.
const placeOf = (selector: string): Promise<Area> =>
  page.evaluate((selector) => {
    const inside = (el: Element): Element[] => [el, ...[...el.children, ...(__roots.get(el)?.children ?? [])].flatMap(inside)];
    const boxes = inside(document.querySelector(selector)!).map((el) => el.getBoundingClientRect()).filter((box) => box.width && box.height);
    return { left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) };
  }, selector);
// The pixels that differ, by more than `step` in any color.
const differing = (a: PNG, b: PNG, step = 0, counts = (_x: number, _y: number): boolean => true): number => {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if ([0, 1, 2].some((c) => Math.abs(a.data[i + c]! - b.data[i + c]!) > step) && counts((i / 4) % a.width, Math.floor(i / 4 / a.width))) n++;
  return n;
};
const isIn = (x: number, y: number, { left, top, right, bottom }: Area, room = 0): boolean => x >= left - room && x < right + room && y >= top - room && y < bottom + room;

// Two that are as wide as each other in this font, so that nothing beside them moves.
const PAIRS = [["4829", "7153"], ["4111 1111", "7020 3355"], ["48", "71"], ["829-114", "503-762"]] as const;

// {v} is what was typed, {boxes} the same in one element for each letter. Null for a page that is none of
// loupe's promises: one or two letters are not looked for away from their field.
function build(number: number): string | null {
  const next = random(SEED * 100_000 + number);
  const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  const RED = "color:#c00";
  // A field that shows nothing itself. How is only decided once, but where the fade is differs.
  const clear = one([true, true, false]);
  const over = one([true, true, false]);
  const ON_IT = "position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0;margin:0;padding:0;font:inherit;";
  const place = over ? ON_IT : one(["position:absolute;left:0;top:150px;width:200px;height:40px;box-sizing:border-box;font:inherit;", "position:absolute;left:-9999px;"]);
  const field = (style: string): string => one([`<input style="${place}${style}" value="{v}">`, `<textarea style="${place}resize:none;overflow:hidden;${style}">{v}</textarea>`]);
  const box = (inner: string, style = ""): string => one([`<div style="${style}">${inner}</div>`, `<label style="display:block;${style}">${inner}</label>`]);
  const host = (inner: string, style = ""): string => { const tag = one(["x-open", "x-closed"]); return `<${tag} style="display:block;${style}"><template>${inner}</template></${tag}>`; };
  const boxless = (inner: string): string => one([`<x-island style="display:contents">${inner}</x-island>`, `<form style="display:contents">${inner}</form>`]);

  let typed: string;
  if (clear) {
    const fade = one(["opacity:0", "opacity:.02"]);
    const around = over ? "position:absolute;inset:0;" : "";
    const deep = (inner: string, depth: number): string => (depth ? deep(one([box, box, host])(inner, over ? "height:100%" : ""), depth - 1) : inner);
    typed = one([
      () => field(`${fade}`),
      () => box(deep(field(""), Math.floor(next() * 4)), `${around}${fade}`),
      () => host(deep(field(""), Math.floor(next() * 3)), `${around}${fade}`),
      () => box(box(field(""), `${over ? "height:100%;" : ""}opacity:.3`), `${around}opacity:.3`),
      () => field("color:transparent;background:none"),
      () => field("color:transparent;background:none;text-shadow:0 0 0 transparent"),
      () => field("-webkit-text-fill-color:transparent;background:none"),
      () => field("visibility:hidden"),
      ...(over ? [() => field(`${fade};width:0;height:0`)] : []),
    ])();
  } else typed = one([() => field("background:#fff"), () => box(field("background:none")), () => host(field("background:#fff")), () => field("display:none")])();

  // How the page shows it. Without letters of its own, only a clear field in the same place tells loupe where.
  const inWords = [
    `<span style="${RED}">{v}</span>`,
    `<div style="${RED}">{v}</div>`,
    `<b style="${RED}">{boxes}</b>`,
    `<div style="display:flex">{boxes}</div>`,
    `<pre style="margin:0;font:inherit;background:#fff;pointer-events:none;${RED}">{v}<br></pre>`,
    `<p style="margin:0">Code: {v}.</p>`,
    `<p style="margin:0">Hi <i style="${RED}">{v}</i>, welcome</p>`,
    `<div class="after" data-text="{v}" style="${RED}"></div>`,
    `<div class="before" data-text="{v}" style="${RED}"></div>`,
    `<input type="button" value="Add {v}">`,
    `<input placeholder="Last: {v}" style="width:260px;font:inherit">`,
    `<select style="font:inherit"><option>{v}</option></select>`,
    `<select size="2" style="font:inherit"><optgroup label="{v}"><option>x</option></optgroup></select>`,
    `<ruby>\u5c71\u7530<rt style="${RED}">{v}</rt></ruby>`,
    `<ruby><span>\u5c71\u7530</span><rt>Code {v}</rt></ruby>`,
    `<fieldset style="border:0;margin:0;padding:0"><legend style="${RED}">{v}</legend></fieldset>`,
    `<svg width="220" height="40" style="display:block"><text y="28" fill="#c00">{v}</text></svg>`,
    `<x-open><template><span style="${RED}">{v}</span></template></x-open>`,
    `<x-closed>{v}<template><b style="${RED}"><slot></slot></b></template></x-closed>`,
  ];
  const without = [`<canvas data-text="{v}" width="220" height="40" style="display:block"></canvas>`, `<div style="${RED}">{dots}</div>`];
  // An invisible field takes no focus, so it says nothing about what is drawn in its place.
  const isInPlace = clear && over && !typed.includes("visibility:hidden");
  if (PAIRS[number % PAIRS.length]![0].length < 3 && !isInPlace) return null;
  let shown = isInPlace && next() < 0.35 ? one(without) : one(inWords);
  if (next() < 0.25) shown = boxless(shown);
  if (next() < 0.2) typed = boxless(typed);
  const room = one(["", "", "padding:14px;"]);
  // That moves what is shown out of the place of its field, where so few letters are not looked for.
  const pad = PAIRS[number % PAIRS.length]![0].length < 3 ? "" : room;
  const order = one([true, false]) ? [shown, typed] : [typed, shown];
  // What a page puts over it, or behind it.
  const LINE = "position:fixed;left:0;right:0;top:22px;height:70px;padding-left:200px;";
  const top = one([
    ...Array.from({ length: 6 }, () => ""),
    `<header id="bar" style="${LINE}z-index:2;background:#def">Shop</header>`,
    `<header style="${LINE}z-index:2"><div id="bar" style="height:70px;background:#def">Shop</div></header>`,
    `<header style="${LINE}z-index:2;background:rgba(220,235,255,.8)">Shop</header>`,
    `<div style="${LINE}z-index:-1;background:#ffd"></div>`,
    `<dialog id="bar" style="margin:0;left:190px;top:12px;width:150px;height:90px;padding:0;border:0;background:#def">Sure?</dialog>`,
  ]);
  return `<div id="here" style="position:relative;width:260px;${over ? "height:40px;" : ""}${pad}">${order.join("")}</div><p style="position:absolute;left:300px;top:0;margin:0;color:#070">Beside</p><p style="position:absolute;left:220px;top:150px;margin:0;color:#070">Beside</p><p style="position:absolute;top:200px;margin:0;color:#070">Other words</p>${top}`;
}
function filled(html: string, value: string): string {
  const boxes = [...value].map((c) => `<span style="display:inline-block;width:20px;color:#c00">${c}</span>`).join("");
  return html.replaceAll("{boxes}", boxes).replaceAll("{dots}", [...value.replace(/\W/g, "")].join("·")).replaceAll("{v}", value);
}
describe("a picture says nothing about what was typed", () => {
  // In parts, so that a slow computer does not run into the limit, and a fault names its page.
  const PARTS = 5;
  it.each(Array.from({ length: PARTS }, (_, i) => i))("however the page shows it (part %i)", async (part) => {
    const leaks: string[] = [];
    const spoiled: string[] = [];
    let taken = 0;
    let rows = 0;
    for (let number = part; number < PAGES; number += PARTS) {
      const html = build(number);
      if (!html) continue;
      const seen: Array<PNG | null> = [];
      const plain: PNG[] = [];
      for (const value of PAIRS[number % PAIRS.length]!) {
        await show(filled(html, value));
        await page.evaluate(() => document.querySelector("dialog")?.showModal());
        plain.push(await shoot());
        const taken = await picture();
        seen.push(taken);
        // Outside of what shows it and of its field, every pixel is as on the page. So is what lies over them.
        const here = await placeOf("#here");
        const bar = html.includes(`id="bar"`) ? await placeOf("#bar") : null;
        const away = html.includes("top:150px;width:200px") ? { left: 0, top: 150, right: 200, bottom: 190 } : null;
        const other = taken && differing(plain.at(-1)!, taken, 0, (x, y) => (bar !== null && isIn(x, y, bar)) || !(isIn(x, y, here, 5) || (away && isIn(x, y, away, 5))));
        if (other) spoiled.push(`page ${number}, ${other} pixels\n  ${html}`);
        // Nothing stays hidden. Chrome rounds some colors a little differently when it draws them again.
        if (differing(plain.at(-1)!, await shoot(), 8)) leaks.push(`page ${number} was not put back\n  ${html}`);
      }
      if (!differing(plain[0]!, plain[1]!)) continue;
      rows++;
      const [a, b] = seen;
      if (a && b) taken++;
      if (Boolean(a) !== Boolean(b)) leaks.push(`page ${number} has a picture for one of them only\n  ${html}`);
      if (a && b && differing(a, b)) leaks.push(`page ${number}, ${differing(a, b)} pixels\n  ${html}`);
    }
    expect(leaks).toEqual([]);
    expect(spoiled).toEqual([]);
    expect(rows).toBeGreaterThan(PAGES / PARTS / 3);
    expect(taken).toBe(rows);
  }, 120_000);
});

describe("what it costs", () => {
  // A list like the ones of well known libraries: the clear field holds what the choice is called in code.
  const table = (rows: number): string =>
    `<h1 id="top" style="margin:0">Orders</h1><table>${Array.from({ length: rows }, (_, i) => `<tr><td><div style="position:relative;width:200px;height:52px;padding:8px"><span>In progress</span><input style="position:absolute;left:8px;top:8px;width:120px;height:36px;opacity:0" value="in_progress_${i}"></div></td>${"<td>cell</td>".repeat(7)}</tr>`).join("")}</table>`;
  const look = (area: Area): Promise<{ ms: number; said: unknown }> =>
    page.evaluate(async (area) => {
      let ms = Infinity;
      let said: unknown;
      // Without hiding, so that it is one look, and the fastest of several, because the computer is busy.
      for (let i = 0; i < 7; i++) {
        const from = performance.now();
        said = await __cover({ hide: false, until: 0, grace: 0, area, picked: area });
        ms = Math.min(ms, performance.now() - from);
      }
      return { ms, said };
    }, area);

  it("a long table of lists to choose from keeps the picture of its heading, and costs no more for each row", async () => {
    await show(table(400));
    const heading = { left: 0, top: 0, right: SIZE.width, bottom: 36 };
    expect(await picture(heading)).not.toBeNull();
    const many = await look(AREA);
    await show(table(100));
    const few = await look(AREA);
    // Four times the rows. The square of that would be sixteen.
    expect(many.ms / Math.max(few.ms, 0.5)).toBeLessThan(8);
    expect(many.ms).toBeLessThan(150);
  });

  // Every field in the window has something of its own behind it, and a header lies over some of them.
  it("a whole long table of clear fields that is picked costs no more for each row", async () => {
    const whole = { left: 0, top: 0, right: SIZE.width, bottom: 30_000 };
    const header = `<header style="position:fixed;inset:0 0 auto;height:40px;background:#def">Orders</header>`;
    await show(table(400) + header);
    const many = await look(whole);
    await show(table(100) + header);
    const few = await look(whole);
    if (process.env["SHOW"]) console.log("a look at 100 and 400 rows", few.ms.toFixed(1), many.ms.toFixed(1), "ms");
    expect(many.ms / Math.max(few.ms, 0.5)).toBeLessThan(8);
    expect(many.ms).toBeLessThan(150);
  });

  // The most there is to ask: thirty fields in the window, each with something over it, on a page of 20,000 elements.
  it("a very large page with filled fields under a dialog is still done in time", async () => {
    await show(`<table>${Array.from({ length: 2500 }, (_, i) => `<tr><td><input value="item ${i * 7919}" style="height:6px;font-size:5px;padding:0;border:0"></td>${"<td style='font-size:5px;line-height:6px;padding:0'>x</td>".repeat(6)}</tr>`).join("")}</table><div style="position:fixed;inset:0;background:rgba(0,0,0,.2)"><div style="position:absolute;inset:20px;background:#fff">Sure?</div></div>`);
    const { ms } = await look(AREA);
    if (process.env["SHOW"]) console.log("a look at 30 fields under a dialog on 20,000 elements", Math.round(ms), "ms");
    expect(ms).toBeLessThan(400);
  });

  it("a table with a thousand filled fields does not hold the picture up", async () => {
    await show(`<table>${Array.from({ length: 1000 }, (_, i) => `<tr><td><input value="item ${i * 7919}"></td><td>pale ${i}</td><td><a href="/x/${i}">open ${i}</a></td></tr>`).join("")}</table>`);
    const { ms } = await look(AREA);
    if (process.env["SHOW"]) console.log("a look at 1,000 filled fields", Math.round(ms), "ms");
    expect(ms).toBeLessThan(250);
  });

  it("a very large page costs little, with nothing typed and with something typed", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => `<div><b>Name ${i}</b><span><i>some words about item ${i}, which go on for a while</i></span><a href="/x/${i}">open</a><p><u>x</u><em title="t">more ${i}</em></p></div>`).join("");
    await show(`<input id="f">${rows}`);
    const nothing = await look(AREA);
    await page.fill("#f", "Sample 4471");
    const something = await look(AREA);
    expect(nothing.ms).toBeLessThan(60);
    expect(something.ms).toBeLessThan(150);
  });
});

// {v} is what was typed. {dots} is the same with a dot between the letters, which no text search finds.
const OVER = "position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0;margin:0;padding:0;font:inherit;";
const inBox = (inner: string, style = ""): string => `<div style="position:relative;width:260px;height:40px;${style}">${inner}</div>`;
const DOTS = `<div style="color:#c00">{dots}</div>`;
const CANVAS = `<canvas data-text="{v}" width="260" height="40" style="display:block"></canvas>`;
const hint = (field: string): string => inBox(`<input aria-hidden="true" tabindex="-1" readonly style="${OVER}color:#999;pointer-events:none;background:none" value="{v} Main Street">${field}`);
const SPRITE = `<svg width="0" height="0" style="position:absolute"><defs><text id="a" y="28" fill="#c00">{v}</text><g id="b"><use href="#a"/></g></defs><symbol id="c"><text y="28" fill="#c00">{v}</text></symbol></svg><input value="{v}" style="position:absolute;top:150px">`;
const used = (id: string): string => `${SPRITE}<svg width="260" height="40" style="display:block"><use href="#${id}"/></svg>`;
const NOTHING = "/nothing.png";

describe("a picture says nothing about what was typed, whoever draws it", () => {
  const rows: Array<[string, string, string?]> = [
    // A second field for the suggestion, the way a well known library for search fields does it.
    ["a suggestion in a field of its own behind it", hint(`<input style="${OVER}background:none" value="{v}">`)],
    ["the same on top of it", inBox(`<input style="${OVER}background:none" value="{v}"><input aria-hidden="true" tabindex="-1" readonly style="${OVER}color:#999;pointer-events:none;background:none" value="{v} Main Street">`)],
    ["a suggestion in a text area", inBox(`<textarea aria-hidden="true" tabindex="-1" style="${OVER}color:#999;pointer-events:none;background:none">{v} Main Street</textarea><textarea style="${OVER}background:none">{v}</textarea>`)],
    ["a suggestion beside it", `<input value="{v}" style="width:120px;font:inherit"><input readonly aria-hidden="true" tabindex="-1" style="width:220px;font:inherit;pointer-events:none" value="{v} Main">`],
    // Fields that show nothing themselves, in every way there is to do that, over something that is no text.
    ...["opacity:0", "opacity:.05", "width:0;height:0", "width:0", "width:1px;height:1px", "font-size:0", "filter:opacity(0)", "clip-path:inset(100%)", "clip:rect(0,0,0,0)", "text-indent:-999px", "color:transparent;background:none", "z-index:-1", "transform:scale(0)", "mask-image:linear-gradient(transparent,transparent)"].flatMap((style): Array<[string, string]> => [
      [`dots under a field with ${style}`, inBox(`${DOTS}<input style="${OVER}background:none;${style}" value="{v}">`)],
      [`a canvas under a field with ${style}`, inBox(`<input style="${OVER}background:none;${style}" value="{v}">${CANVAS}`)],
    ]),
    ["a canvas with a field in a dot that nobody sees", inBox(`${CANVAS}<div style="position:absolute;width:1px;height:1px;overflow:hidden"><input value="{v}"></div>`)],
    ["dots with a faded field in a closed slot", inBox(`${DOTS}<x-closed style="position:absolute;inset:0"><input style="${OVER}" value="{v}"><template><div style="position:absolute;inset:0;opacity:0"><slot></slot></div></template></x-closed>`)],
    ["dots over a field in a wide row", `<div style="position:relative;width:900px;height:40px"><input style="${OVER}opacity:0" value="{v}"><span style="position:absolute;left:4px;top:0;pointer-events:none;color:#c00">{dots}</span></div>`],
    ["dots over a field, both directly in a large form", `<form style="position:relative;height:400px;width:800px"><input style="position:absolute;left:0;top:0;width:260px;height:40px;border:0;font:inherit;opacity:0" value="{v}"><div style="position:absolute;left:0;top:0;width:260px;height:40px;background:#fff;color:#c00">{dots}</div></form>`],
    ["a canvas that another field's copy touches", `${inBox(`${CANVAS}<input style="${OVER}opacity:0" value="{v}">`, "padding:8px;height:56px;")}<p style="margin:-10px 0 0">HelloWorld</p><input value="HelloWorld" style="position:absolute;top:150px">`],
    ["a canvas under a field as small as a cursor", inBox(`${CANVAS}<input style="position:absolute;left:90px;top:6px;width:10px;height:28px;border:0;padding:0;opacity:0" value="{v}">`)],
    ["the words of an image button without its image", `<input type="image" src="${NOTHING}" alt="Pay {v}" style="display:block"><input value="{v}" style="position:absolute;top:150px">`],
    ["the value of an image button without its image", `<input type="image" src="${NOTHING}" value="Pay {v}" style="display:block"><input value="{v}" style="position:absolute;top:150px">`],
    ["a drawing that uses a text again", used("a")],
    ["a drawing that uses one that uses it", used("b")],
    ["a symbol", used("c")],
    ["words that a style puts into something invisible", `<style>.only{visibility:hidden}.only::before{visibility:visible;content:attr(data-text);color:#c00}</style><div class="only" data-text="{v}">x</div><input value="{v}" style="position:absolute;top:150px">`],
    // What lies on top, or seems to.
    ["dots under a header like glass", inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`) + `<header style="position:fixed;inset:0 0 auto;height:60px;background:rgba(255,255,255,.7)"><b style="margin-left:200px">Shop</b></header>`],
    ["dots under a header that is faded a little", inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`) + `<header style="position:fixed;inset:0 0 auto;height:60px;background:#fff;opacity:.9"><b style="margin-left:200px">Shop</b></header>`],
    ["dots behind the round corner of a dialog", inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`) + `<div role="dialog" style="position:fixed;left:2px;top:4px;width:400px;height:200px;border-radius:40px;background:#eef"><p style="margin:80px">Sure?</p></div>`],
    ["dots behind a dialog that is turned", inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`) + `<div role="dialog" style="position:fixed;left:60px;top:-40px;width:300px;height:160px;transform:rotate(20deg);background:#eef"></div>`],
    ["dots over a colored bar that is no part of it", `<div style="position:absolute;inset:0 0 auto;height:60px;background:#def"></div><div style="position:relative;width:260px;height:40px;pointer-events:none">${DOTS}<input style="${OVER}opacity:0" value="{v}"></div>`],
    ["the same where a page lets nobody press the field, whatever else says so", `<style>.off,.off *{pointer-events:none !important}</style><div style="position:absolute;inset:0 0 auto;height:60px;background:#def"></div><div class="off" style="position:relative;width:260px;height:40px">${DOTS}<input style="${OVER}opacity:0" value="{v}"></div>`],
    ["dots on a card of their own that is larger than the field under it", inBox(`<input style="position:absolute;left:0;top:0;width:200px;height:30px;border:0;font:inherit" value="{v}"><div style="position:absolute;left:0;top:0;width:260px;height:70px;background:#fff">${DOTS}</div>`)],
    ["the same under a header like glass", inBox(`<input style="position:absolute;left:0;top:0;width:200px;height:30px;border:0;font:inherit" value="{v}"><div style="position:absolute;left:0;top:0;width:260px;height:70px;background:#fff">${DOTS}</div>`) + `<header style="position:fixed;inset:0 0 auto;height:60px;background:rgba(255,255,255,.7)"><b style="margin-left:200px">Shop</b></header>`],
    ["dots on a page that is switched off, with a colored bar behind it", `<div style="position:fixed;inset:0 0 auto;height:100px;background:#def"></div><div inert style="position:relative;z-index:1">${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div>`],
    ["the same with a bar that comes after it in the HTML", `<div inert style="position:relative;z-index:1">${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div><div style="position:fixed;inset:0 0 auto;height:100px;background:#def"></div>`],
    ["dots behind the dim space around a dialog", `<div inert>${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div><div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div><div style="position:fixed;inset:0"><div role="dialog" style="position:absolute;left:180px;top:20px;width:200px;height:120px;background:#fff">Sure?</div></div>`],
    ["the same with an open dialog of the browser", `${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}<dialog style="margin:60px 0 0 120px">Sure?</dialog>`, `document.querySelector("dialog").showModal()`],
    // What seems to cut it off, and does not.
    ["dots placed by hand outside a box that cuts off", `<div style="height:20px;overflow:hidden"><div style="position:absolute;left:0;top:60px;width:260px;height:40px">${DOTS}<input style="${OVER}opacity:0" value="{v}"></div></div>`],
    ["dots in the margin that a box leaves", `<div style="height:4px;overflow:clip;overflow-clip-margin:50px">${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div>`],
    ["dots under a box that only cuts sideways", `<div style="height:4px;overflow-x:clip">${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div>`],
    ["dots in an open menu inside a box that cuts off", `<div style="height:20px;overflow:hidden;transform:translateX(1px)"><div popover style="margin:0;top:60px;left:0;border:0;padding:0">${inBox(`${DOTS}<input style="${OVER}opacity:0" value="{v}">`)}</div></div>`, `document.querySelector("[popover]").showPopover()`],
  ];
  it.each(rows)("%s", async (_name, html, script = "0") => {
    const [seen, taken]: [PNG[], PNG[]] = [[], []];
    for (const value of PAIRS[0]) {
      await show(filled(`${html}<p style="position:absolute;left:0;top:200px;margin:0;color:#070">Other words</p>`, value));
      await page.evaluate(script);
      seen.push(await shoot());
      const shot = await picture();
      expect(shot).not.toBeNull();
      taken.push(shot!);
      if (process.env["OUT"]) writeFileSync(`${process.env["OUT"]}/leak-${rows.findIndex(([name]) => name === _name)}-${value}.png`, PNG.sync.write(shot!));
    }
    // On the page itself it can be seen, unless the field shows nothing and neither does the page.
    expect(differing(seen[0]!, seen[1]!)).toBeGreaterThan(0);
    expect(differing(taken[0]!, taken[1]!)).toBe(0);
    // And it is a picture of something.
    expect(differing(taken[0]!, seen[0]!, 0, (_x, y) => y > 195)).toBe(0);
  });
});

describe("a picture is not spoiled for nothing", () => {
  const FORM = `<form style="height:900px;width:400px">${`<input style="display:block;width:380px;height:44px;box-sizing:border-box;margin:0 0 6px;font:inherit" value="Sample 4471">`.repeat(9)}</form>`;
  const DIM = `<div style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>`;
  const panel = (style = "background:#fff"): string => `<div style="position:fixed;inset:0;display:grid;place-items:center"><div role="dialog" style="${style};width:320px;padding:12px;border-radius:14px"><p style="margin:0">Delete it?</p><button id="t" style="font:inherit;padding:8px">Delete</button></div></div>`;
  const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"><rect width="300" height="180" fill="#386"/><circle cx="150" cy="90" r="60" fill="#fd6"/></svg>')}`;
  // {t} marks what is picked. Everything typed is out of its sight, so its picture has to be what the page shows.
  const pages: Array<[string, string, string?]> = [
    ["a button in an open dialog over a filled form", `${FORM}<dialog style="border-radius:14px"><p style="margin:0">Delete it?</p><button id="t" style="font:inherit;padding:8px">Delete</button></dialog>`, `document.querySelector("dialog").showModal()`],
    ["one in a library's dialog, with the page switched off", `<div inert>${FORM}</div>${DIM}${panel()}`],
    ["one in a library's dialog, where the page takes no mouse", `<div aria-hidden="true" style="pointer-events:none">${FORM}</div>${DIM}${panel()}`],
    ["one in a dialog that comes first in the HTML", `<div style="position:relative;z-index:10">${DIM}${panel()}</div><div inert>${FORM}</div>`],
    ["one in a dialog with a gradient behind it", `<div inert>${FORM}</div>${DIM}${panel("background:linear-gradient(#fff,#dde)")}`],
    ["one in a dialog like glass", `${FORM}${DIM}${panel("background:rgba(255,255,255,.96);backdrop-filter:blur(20px)")}`],
    ["one in a dialog that is a web component", `${FORM}<x-closed><button id="t" style="font:inherit;padding:8px">Delete</button><template>${DIM}<div style="position:fixed;left:40px;top:30px;width:320px;height:160px;background:#fff"><slot></slot></div></template></x-closed>`],
    ["one in a small dialog over a large editor", `<textarea style="width:400px;height:250px;font:inherit">Sample 4471</textarea>${DIM}${panel()}`],
    ["a header that stays, with a filled field under it", `<header id="t" style="position:sticky;top:0;height:60px;background:#def">Shop <a href="#">Cart</a></header>${FORM}`, "scrollTo(0, 60)"],
    ["a link in a header that is fixed, half over a field", `<header style="position:fixed;top:0;left:0;right:0"><div style="height:60px;background:#def">Shop <a id="t" href="#">Cart</a></div></header><div style="padding-top:60px">${FORM}</div>`, "scrollTo(0, 80)"],
    ["a toolbar above a part that scrolls, with a field scrolled out of sight under it", `<div id="t" style="height:50px">Tools <a href="#">Undo</a></div><div style="height:200px;overflow:auto">${FORM}</div>`, `document.querySelector("form").parentElement.scrollTop = 60`],
    ["a toolbar below one that is cut off", `<div style="height:70px;overflow:hidden">${FORM}</div><div id="t" style="height:50px">Tools <a href="#">Undo</a></div>`],
    ["a heading on a page with a filled field without a size", `<input style="position:absolute;width:0;height:0;border:0;padding:0" value="Sample 4471"><h1 id="t" style="margin:0">A heading</h1>`],
    ["a menu over the next field", `<div style="position:relative;height:900px;width:400px"><button>Sort</button><ul id="t" style="position:absolute;left:0;top:40px;z-index:3;width:240px;margin:0;padding:8px;background:#fff;border:1px solid"><li>Newest<li>Oldest</ul>${FORM}</div>`],
    ["an open menu of the browser", `${FORM}<div popover id="t" style="margin:0;left:20px;top:20px;padding:8px">Newest</div>`, "t.showPopover()"],
    ["a large photo over the page", `${FORM}<div style="position:fixed;inset:0;background:rgba(0,0,0,.9)"><img id="t" src="${PHOTO}" style="margin:30px"></div>`, `document.querySelector("img").decode()`],
    ["what is under a search over the whole page that is closed", `<h1 id="t" style="margin:0">A heading</h1><div style="position:fixed;inset:0;opacity:0;pointer-events:none"><input style="width:380px;height:50px" value="Sample 4471"></div>`],
    ["the heading of a part that is folded up", `<section style="width:400px"><h2 id="t" style="margin:0">Address</h2><div style="height:0;overflow:hidden"><input style="width:380px;height:50px" value="Sample 4471"><input style="position:relative;width:1px;height:1px" value="Sample 4471"></div></section>`],
    ["a slide beside one with a filled field", `<div style="width:400px;overflow:hidden"><div style="display:flex;width:800px;transform:translateX(-400px)"><div style="width:400px"><input style="width:380px;height:50px" value="Sample 4471"></div><p id="t" style="margin:0;width:400px">The second slide</p></div></div>`],
    ["a list to choose from that keeps its choice in a hidden field", `<div style="width:260px"><button id="t" role="combobox" aria-expanded="false" style="font:inherit;width:240px">Florida</button><input aria-hidden="true" tabindex="-1" style="clip-path:inset(50%);overflow:hidden;white-space:nowrap;border:0;padding:0;width:1px;height:1px;margin:-1px;position:absolute" value="florida-1"></div>`],
    ["another that fades it out", `<div style="position:relative;width:240px;height:44px"><div id="t" role="combobox" tabindex="0">Florida</div><input aria-hidden="true" tabindex="-1" style="${OVER}opacity:0;pointer-events:none" value="florida-1"></div>`],
  ];
  it.each(pages)("%s", async (_name, html, script = "0") => {
    await show(html);
    await page.evaluate(script);
    const picked = await placeOf("#t");
    const inside = (x: number, y: number): boolean => isIn(x, y, picked, -1);
    const seen = await shoot();
    const taken = await picture({ left: picked.left - 6, top: picked.top - 6, right: picked.right + 6, bottom: picked.bottom + 6 }, picked);
    expect(taken).not.toBeNull();
    if (process.env["OUT"]) writeFileSync(`${process.env["OUT"]}/stay-${pages.findIndex(([name]) => name === _name)}.png`, PNG.sync.write(taken!));
    expect(differing(taken!, seen, 0, inside)).toBe(0);
  });
});

describe("what is only in the way", () => {
  const FADED = `<div style="position:absolute;left:0;top:120px;width:200px;height:60px;opacity:0"><input style="width:100%;height:100%" value="jane@site.test"></div>`;
  it("a form that is there and cannot be seen is gray only where it is", async () => {
    await show(`<p style="margin:0">Some words</p>${FADED}<p style="position:absolute;left:220px;top:130px;margin:0">Beside it</p>`);
    const before = await shoot();
    const taken = (await picture())!;
    const isAway = (x: number, y: number): boolean => !isIn(x, y, { left: 0, top: 120, right: 200, bottom: 180 }, 5);
    expect(differing(taken, before, 0, isAway)).toBe(0);
    // Nothing is left of what is only there.
    expect(await picture({ left: 0, top: 110, right: 200, bottom: 190 }, { left: 10, top: 130, right: 190, bottom: 170 })).toBeNull();
  });

  // Tools that build pages out of parts put one around each part.
  it("a wrapper without a box around a field and what shows it does not cost the picture", async () => {
    const drawn = (v: string): string => `<x-island style="display:contents"><form style="display:contents"><div style="position:relative;width:220px;height:40px"><canvas data-text="${v}" width="220" height="40"></canvas><input style="position:absolute;inset:0;width:220px;height:40px;opacity:0" value="${v}"></div></form></x-island>`;
    const taken: Array<PNG | null> = [];
    for (const v of PAIRS[0]) {
      await show(drawn(v));
      taken.push(await picture());
    }
    expect(taken.every(Boolean) && differing(taken[0]!, taken[1]!)).toBe(0);
  });

  // The library keeps the choice in a field of its own, for the form. Nobody can type in it.
  it("a field that nobody can type in does not count", async () => {
    const select = `<div style="position:relative;width:200px;height:40px"><div role="combobox" tabindex="0">Active</div><input aria-hidden="true" tabindex="-1" style="position:absolute;inset:0;opacity:0;pointer-events:none" value="active"></div><p id="words" style="margin:0">3 active orders</p>`;
    await show(select);
    const before = await shoot();
    const taken = await picture();
    expect(taken && differing(before, taken)).toBe(0);
    // All three are needed. Without one of them somebody could.
    for (const without of [`aria-hidden="true"`, `tabindex="-1"`, "pointer-events:none"]) {
      await show(select.replace(without, ""));
      expect(differing(before, (await picture())!), without).toBeGreaterThan(0);
    }
  });

  // Nobody can type in these as they are now, so they are not what a person sees their typing in.
  it.each([
    ["a tab that is not chosen", `<div style="position:relative;height:80px"><div style="position:absolute;inset:0;visibility:hidden"><input style="width:240px;height:40px" value="Sample 4471"></div><p style="position:absolute;inset:0;margin:0">Words of this tab</p></div>`],
    ["a search bar that is closed and keeps its search", `<h1 style="margin:0">A heading</h1><form style="position:absolute;top:0;left:0;width:300px;height:44px;visibility:hidden;opacity:0"><input style="width:100%;height:100%" value="Sample 4471"></form>`],
    ["a wide wrapper with nothing there", `<div style="visibility:hidden;padding:10px"><input style="width:200px;height:40px" value="Sample 4471"></div><p style="margin:0">Words under it</p>`],
  ])("a filled field in %s does not cost the picture", async (_name, body) => {
    await show(body);
    const before = await shoot();
    const taken = await picture();
    expect(taken && differing(before, taken)).toBe(0);
  });

  // A text area that grows with its text has a second one beside it or at the top of the page, to measure with.
  it.each([
    ["beside it", (helper: string) => `<div style="position:relative;width:240px"><textarea style="width:240px;height:60px;font:inherit">{v}</textarea>${helper}</div><p style="margin:0">Other words</p>`],
    ["at the top of the page", (helper: string) => `${helper}<p style="margin:0">Other words</p><textarea style="width:240px;height:60px;font:inherit">{v}</textarea>`],
  ])("the helper of a text area that grows does not cost the picture, %s", async (_name, around) => {
    const helper = `<textarea aria-hidden="true" readonly tabindex="-1" style="visibility:hidden;position:absolute;overflow:hidden;height:0;top:0;left:0;width:240px;padding:0;border:0;z-index:-1000">{v}</textarea>`;
    const taken: Array<PNG | null> = [];
    for (const v of PAIRS[0]) {
      await show(around(helper).replaceAll("{v}", v));
      taken.push(await picture());
    }
    expect(taken.every(Boolean) && differing(taken[0]!, taken[1]!)).toBe(0);
  });

  it("an editor without a box in a part that is not shown does not cost the picture", async () => {
    await show(`<div style="display:none"><x-island style="display:contents" contenteditable="true">Sample 4471</x-island></div><p style="margin:0">Words</p>`);
    const before = await shoot();
    expect(differing(before, (await picture())!)).toBe(0);
  });

  it("there is no picture when one copy is all there is in it", async () => {
    await show(`<input value="Sample 4471" style="margin-top:100px"><p id="t" style="position:absolute;top:0;margin:0;width:200px">Sample 4471</p>`);
    expect(await picture({ left: 0, top: 0, right: 200, bottom: 36 })).toBeNull();
    expect(await picture({ left: 0, top: 0, right: 200, bottom: 90 })).not.toBeNull();
  });
});
