import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import { random } from "./helpers/random";

// The function that hides what somebody typed, called directly, on pages put together at random. The seed is
// fixed, so it is the same pages every time. If the picture is the same whatever was typed, it says nothing
// about what was typed.
interface Area { left: number; top: number; right: number; bottom: number }
declare const __cover: (options: { hide: boolean; until: number; grace: number; area: Area; picked: Area }) => Promise<false | { inArea: boolean; unsure: boolean }>;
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
// The picture loupe would take, or null when it takes none.
async function picture(area = AREA): Promise<PNG | null> {
  const said = await page.evaluate((area) => __cover({ hide: true, until: Date.now() + 60_000, grace: 60_000, area, picked: area }), area);
  const taken = said && !said.unsure ? await shoot() : null;
  await page.evaluate("globalThis.__loupeUncover?.()");
  return taken;
}
// The pixels that differ, by more than `step` in any color.
const differing = (a: PNG, b: PNG, step = 0): number => {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if ([0, 1, 2].some((c) => Math.abs(a.data[i + c]! - b.data[i + c]!) > step)) n++;
  return n;
};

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
  const pad = one(["", "", "padding:14px;"]);
  const order = one([true, false]) ? [shown, typed] : [typed, shown];
  return `<div style="position:relative;width:260px;${over ? "height:40px;" : ""}${pad}">${order.join("")}</div><p style="position:absolute;top:200px;margin:0;color:#070">Other words</p>`;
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
    let taken = 0;
    let rows = 0;
    for (let number = part; number < PAGES; number += PARTS) {
      const html = build(number);
      if (!html) continue;
      const seen: Array<PNG | null> = [];
      const plain: PNG[] = [];
      for (const value of PAIRS[number % PAIRS.length]!) {
        await show(filled(html, value));
        plain.push(await shoot());
        seen.push(await picture());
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
    // Taking none would be safe too, and of no use.
    expect(rows).toBeGreaterThan(PAGES / PARTS / 3);
    expect(taken / rows).toBeGreaterThan(0.5);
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
    // One of the lists itself: nobody can say what shows it.
    expect(await picture({ left: 0, top: 60, right: SIZE.width, bottom: 260 })).toBeNull();
    const many = await look(AREA);
    await show(table(100));
    const few = await look(AREA);
    // Four times the rows. The square of that would be sixteen.
    expect(many.ms / Math.max(few.ms, 0.5)).toBeLessThan(8);
    expect(many.ms).toBeLessThan(150);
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

describe("what is only in the way", () => {
  const FADED = `<div style="position:absolute;left:0;top:120px;width:200px;height:60px;opacity:0"><input style="width:100%;height:100%" value="jane@site.test"></div>`;
  it("a form that is there and cannot be seen costs the picture only where it is", async () => {
    const under = { left: 0, top: 110, right: 200, bottom: 190 };
    await show(`<p style="margin:0">Some words</p>${FADED}<p style="position:absolute;top:130px;margin:0">Under it</p>`);
    expect(await picture({ left: 0, top: 0, right: 200, bottom: 36 })).not.toBeNull();
    expect(await picture(under)).toBeNull();
    // With nothing there to see, nothing can say it either.
    await show(`<p style="margin:0">Some words</p>${FADED}`);
    expect(await picture(under)).not.toBeNull();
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
      const other = await picture();
      expect(other === null || differing(before, other) > 0, without).toBe(true);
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

  it("there is no picture when one copy is all there is in it", async () => {
    await show(`<input value="Sample 4471" style="margin-top:100px"><p id="t" style="position:absolute;top:0;margin:0;width:200px">Sample 4471</p>`);
    expect(await picture({ left: 0, top: 0, right: 200, bottom: 36 })).toBeNull();
    expect(await picture({ left: 0, top: 0, right: 200, bottom: 90 })).not.toBeNull();
  });
});
