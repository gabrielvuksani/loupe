import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { InPage } from "@loupe/engine/in-page";
import { inPageScript } from "../src/in-page-script";
import { serve, type Site } from "./helpers/serve";

// Focus order against the real Tab key, on pages put together at random. The seed is fixed, so it is
// the same pages every time.
declare const __loupe: InPage;
declare const rememberOpeners: () => WeakMap<Element, Element | null>;

const SEED = Number(process.env["SEED"] ?? 1);
const PAGES = Number(process.env["PAGES"] ?? 600);
const TABS = 4;

// What the extension keeps from the moment a page opens.
const KEEPER = buildSync({ stdin: { contents: `import { rememberOpeners } from "@loupe/engine"; Object.assign(globalThis, { rememberOpeners });`, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts" }, bundle: true, format: "iife", write: false }).outputFiles[0]!.text;

let browser: Browser;
let site: Site;
beforeAll(async () => {
  browser = await chromium.launch();
  // For what an <object> and an <embed> show. Everything else is not there.
  site = await serve((req, res) => void res.writeHead(req.url === "/a.svg" || req.url === "/" ? 200 : 404, { "content-type": req.url === "/a.svg" ? "image/svg+xml" : "text/html" }).end(req.url === "/a.svg" ? `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>` : "x"));
});
afterAll(async () => {
  await browser?.close();
  await site?.close();
});

// Small and good enough. Each page has a generator of its own, so one can be built again by its number.
function random(seed: number): () => number {
  let s = Math.imul(seed, 0x9e3779b1);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Not in here:
// - a tabindex above 0 inside <details> or an editor, or any on <details> itself. No real page has it.
// - a menu together with its button in one slot, which an open <details> has too. After the menu, Chrome
//   skips what is between the two, or goes round in it. That is a fault of Chrome, and loupe's number
//   is where the stop belongs.
// - a tabindex on an <object> that shows what is inside it. No real page has it.
function build(number: number): string {
  const next = random(SEED * 100_000 + number);
  const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  let ids = 0;
  let noManual = 0;
  let inSlot = 0;
  const id = (): string => `e${++ids}`;
  const tab = (): string => one(["", "", "", "", "", ` tabindex="0"`, ` tabindex="-1"`, ...(noManual ? [] : [` tabindex="1"`, ` tabindex="2"`])]);
  const LINES = "<p>a<br>b<br>c<br>d</p>";
  const some = (depth: number, n = 1 + Math.floor(next() * 3)): string => Array.from({ length: n }, () => thing(depth - 1)).join("");
  const leaves: Array<() => string> = [
    () => `<button id="${id()}"${tab()}>b</button>`,
    () => `<button id="${id()}"${one([" disabled", " inert", ""])}>b</button>`,
    () => `<a id="${id()}"${one([` href="#x"`, ` href="#x"`, ""])}${tab()}>a</a>`,
    () => `<input id="${id()}"${tab()}>`,
    () => `<input id="${id()}" type="radio" name="g${one([1, 2])}"${one(["", " checked", " disabled", " checked disabled", " inert", " checked inert", ` style="display:none"`, ` checked style="visibility:hidden"`])}${tab()}>`,
    () => `<input id="${id()}" type="radio" name="g${one([1, 2])}"${one(["", "", " checked"])}>`,
    () => `<input id="${id()}" type="checkbox" style="${one(["", "display:none", "opacity:0", "width:0;height:0"])}">`,
    () => `<select id="${id()}"${tab()}><option>1</select>`,
    () => `<textarea id="${id()}"${one(["", " readonly", " disabled"])}></textarea>`,
    () => `<div id="${id()}"${tab()}>text</div>`,
    () => `<div id="${id()}" style="overflow:auto;height:20px;width:60px"${tab()}>${LINES}</div>`,
    () => `<div id="${id()}" contenteditable="${one(["true", "false", "", "plaintext-only"])}"${tab()}>e <a id="${id()}" href="#y">l</a></div>`,
    () => `<svg width="40" height="20"><a id="${id()}" ${one([`xlink:href="#x"`, `xlink:href="#x"`, `href="#x"`, ""])}${tab()}><rect width="40" height="20"/></a></svg>`,
    () => `<object id="${id()}" ${one([`data="/a.svg"${tab()}`, `data="/a.svg"`, `data="/gone"`])} width="40" height="20"><button id="${id()}">instead</button></object>`,
    () => `<embed id="${id()}"${one([` src="/a.svg"`, ` src="/a.svg"`, ""])}${tab()} width="40" height="20">`,
    () => `<iframe id="${id()}" srcdoc="<p>x"${one(["", ` tabindex="-1"`])} width="40" height="20"></iframe>`,
  ];
  const menu = (depth: number, name: string): string =>
    `<div id="${name}" popover${one(["", "", `="manual"`])}${one(["", "", ` tabindex="0"`, ` tabindex="-1"`])}${one(["", "", ` style="overflow:auto;height:30px"`])}>${some(depth)}${one(["", `<button id="${id()}" autofocus>f</button>`])}${LINES}</div>`;
  // The page's own order, by the layout. loupe does not follow it, and has to say so.
  const FLOW = "display:flex;flex-direction:row-reverse;reading-flow:flex-visual";
  const opener = (name: string): string => one([`popovertarget="${name}"`, `commandfor="${name}" command="show-popover"`]);
  const boxes: Array<(depth: number) => string> = [
    (d) => `<div>${some(d)}</div>`,
    (d) => `<div id="${id()}"${tab()}>${some(d)}</div>`,
    (d) => `<fieldset${one(["", " disabled"])}><legend>${some(d, 1)}</legend>${some(d)}</fieldset>`,
    (d) => {
      noManual++;
      inSlot++;
      const html = `<details id="${id()}"${one(["", " open"])}>${one([`<summary id="${id()}">s</summary>`, `<summary id="${id()}">s</summary>`, ""])}${some(d)}</details>`;
      noManual--;
      inSlot--;
      return html;
    },
    (d) => `<div inert>${some(d)}</div>`,
    (d) => `<div style="visibility:hidden">${some(d, 1)}<div style="visibility:visible">${some(d, 1)}</div></div>`,
    (d) => `<div style="display:none">${some(d, 1)}</div>`,
    (d) => `<form>${some(d)}</form>`,
    (d) => `<div id="${id()}" style="overflow:auto;height:30px;width:100px"${tab()}>${some(d)}${LINES}</div>`,
    (d) => {
      inSlot++;
      const start = `<x-h id="${id()}"${tab()}${one(["", " data-delegates"])}>${some(d, 1)}`;
      inSlot--;
      return `${start}<template>${some(d, 1)}${one(["<slot></slot>", "<slot></slot>", "", `<div${tab()}><slot></slot></div>`, "<slot>text</slot>"])}${some(d, 1)}</template></x-h>`;
    },
    // A menu with one or two buttons, before or after them. One of them opens it, or it stays closed.
    (d) => {
      if (inSlot) return some(d);
      const name = id();
      const opens = one([0, 0, 1, 2]);
      const html = [`<button type="button" id="${id()}" ${opener(name)}${one(["", "", ` tabindex="-1"`])} data-opens="${opens === 0 ? 1 : ""}">open</button>${some(d, 1)}`, opens === 1 || one([true, false]) ? `<button type="button" id="${id()}" ${opener(name)} data-opens="${opens === 1 ? 1 : ""}">open</button>${some(d, 1)}` : "", menu(d, name)];
      return (one([true, true, false]) ? html : [html[2], html[0], html[1]]).join("");
    },
    (d) => `<div data-shown>${menu(d, id())}</div>`,
    // A script opens it and names the button, which says nothing about it in the HTML.
    (d) => {
      if (inSlot) return some(d);
      const name = id();
      const html = [`<button type="button" id="${id()}" data-source="${name}"${one(["", "", ` tabindex="-1"`])}>open</button>${some(d, 1)}`, menu(d, name)];
      return (one([true, true, false]) ? html : html.reverse()).join("");
    },
    (d) => (next() < 0.8 ? some(d) : `<div style="${FLOW}">${some(d)}</div>`),
    (d) => (next() < 0.8 ? some(d) : `<x-h id="${id()}"${one([` style="${FLOW}"`, ""])}>${some(d)}<template><div style="${FLOW}"><slot></slot></div></template></x-h>`),
    (d) => {
      noManual++;
      const html = `<div id="${id()}" contenteditable>${some(d)}${one(["", `<pre id="${id()}" style="overflow:auto;width:60px">wide wide wide wide</pre>`])}</div>`;
      noManual--;
      return html;
    },
    (d) => `<div style="content-visibility:hidden">${some(d, 1)}</div>`,
    (d) => `<dialog id="${id()}" ${one(["", "open"])}${one(["", ` style="height:40px"`])}>${some(d)}${one(["", LINES])}</dialog>`,
  ];
  const thing = (depth: number): string => (depth <= 0 || next() < 0.45 ? one(leaves)() : one(boxes)(depth));
  const page = `<button id="first">f</button>${some(3, 2 + Math.floor(next() * 2))}`;
  const last = `<button id="last">l</button>`;
  return next() < 0.25 ? `${page}<dialog id="modal" data-modal${one(["", ` style="height:60px"`])}><button id="in">i</button>${some(2)}</dialog>${last}` : page + last;
}

// Runs in the page. Attaches the shadow roots, opens the menus and the dialog, and brings the Tab key
// back to the top.
function setUp(): void {
  Object.assign(window, { openers: rememberOpeners() });
  const all = (within: Document | ShadowRoot, selector: string): HTMLElement[] =>
    [...within.querySelectorAll<HTMLElement>("*")].flatMap((el) => [...(el.matches(selector) ? [el] : []), ...(el.shadowRoot ? all(el.shadowRoot, selector) : [])]);
  for (let hosts = all(document, "x-h:not([data-done])"); hosts.length; hosts = all(document, "x-h:not([data-done])")) {
    for (const host of hosts) {
      host.dataset["done"] = "";
      const template = [...host.children].find((c) => c.localName === "template") as HTMLTemplateElement | undefined;
      const root = host.attachShadow({ mode: "open", delegatesFocus: "delegates" in host.dataset });
      if (template) root.append(template.content);
      template?.remove();
    }
  }
  for (const dialog of all(document, "dialog[data-modal]") as HTMLDialogElement[]) dialog.showModal();
  for (const button of all(document, "[data-opens='1']")) if (button.checkVisibility()) button.click();
  for (const button of all(document, "[data-source]")) if (button.checkVisibility()) (all(button.getRootNode() as Document, `#${button.dataset["source"]}`)[0] as HTMLElement & { showPopover(o: object): void }).showPopover({ source: button });
  for (const menu of all(document, "[data-shown] > [popover]")) if (menu.checkVisibility() || menu.parentElement!.checkVisibility()) menu.showPopover();
  const top = document.createElement("i");
  top.tabIndex = 1;
  (document.querySelector("dialog:modal") ?? document.body).prepend(top);
  top.focus();
}

const deepest = (): string | null => {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return !el || el === document.body || el === document.documentElement ? null : el.id || el.localName;
};

async function compare(page: Page, number: number): Promise<string | null> {
  const html = build(number);
  if (!page.url().startsWith(site.url)) await page.goto(site.url);
  await page.setContent(`<!doctype html><body>${html}</body>`);
  await page.evaluate(`${inPageScript()};${KEEPER}`);
  await page.evaluate(setUp);
  const real: string[] = [];
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(deepest);
    if (i === 0) await page.evaluate(() => document.querySelector("i")!.remove());
    if (!at || (at === real[0] && real.length > 1)) break;
    // From a link inside an editor, Chrome first goes back to the editor once more.
    if (!real.includes(at)) real.push(at);
  }
  const said = await page.evaluate(() => {
    const { stops, unsure } = __loupe.tabOrder((window as unknown as { openers: WeakMap<Element, Element | null> }).openers);
    return { ids: stops.map((s) => s.el.id || s.el.localName), unsure };
  });
  // A word about it is as good, when there is a reason for one.
  const reasons: Array<[RegExp, boolean]> = [
    [/reading order of its own/, html.includes("reading-flow")],
    [/which button opened/, /<template>.*popover/s.test(html)],
    [/embedded content/, /<object|<embed/.test(html)],
  ];
  const unfounded = said.unsure.some((words) => !reasons.some(([about, is]) => is && about.test(words)));
  if (!unfounded && (said.unsure.length || JSON.stringify(said.ids) === JSON.stringify(real))) return null;
  return `page ${number}\n  ${html}\n  loupe ${said.ids.join(" ")} ${said.unsure.join(" ")}\n  Tab   ${real.join(" ")}`;
}

it("visits what the Tab key visits, in the same order", async () => {
  const different: string[] = [];
  let number = 0;
  await Promise.all(
    Array.from({ length: TABS }, async () => {
      const page = await browser.newPage();
      while (number < PAGES) {
        const found = await compare(page, number++);
        if (found) different.push(found);
      }
    }),
  );
  if (process.env["SHOW"]) (await import("node:fs")).writeFileSync(process.env["SHOW"], `${different.length} of ${PAGES}\n${different.sort((a, b) => a.length - b.length).join("\n")}`);
  expect(different).toEqual([]);
}, 300_000); // Under twenty seconds on a quiet computer, and nearly two minutes on a busy one.
