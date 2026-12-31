import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrowserContext, Page, Worker } from "playwright";
import { openBrowser, scriptOf } from "./helpers/extension";
import { page as html, serve, type Site } from "./helpers/serve";

// What somebody types in an editor leaves the page nowhere, however the editor is built and whatever makes it one, and
// a picture waits for a click exactly then. This runs as loupe's own scripts in the extension, because only there can
// they look into a closed web component.
let site: Site;
let context: BrowserContext;
let page: Page;
let worker: Worker;
let loupe: (expression: string) => Promise<unknown>;
beforeAll(async () => {
  site = await serve({ "/note": html(`<div id="at"></div>`) });
  context = await openBrowser();
  page = await context.newPage();
  await page.goto(`${site.url}/note?find=Secret+4471`);
  loupe = await scriptOf(page);
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await run("/in-page.js");
});
afterAll(async () => {
  await context?.close();
  await site?.close();
});
const run = (file: string): Promise<unknown> =>
  worker.evaluate(`chrome.tabs.query({ url: "*://*/note*" }).then(([tab]) => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["${file}"] })).then(([frame]) => frame.result)`);
// The one question before a picture.
const isPictureWaiting = (): Promise<unknown> => run("/typed.js");

type Words = readonly [string, string];
const LONG: Words = ["Secret", "4471"];
// Too short to be looked for anywhere else on the page. Only the editor itself says that they are typed.
const SHORT: Words = ["\u0416", "\u0429"];

// The HTML on the page, and by name what is in the shadow root of each component. `data-box` is on what can be typed in.
type Built = (w: Words) => { body: string; roots?: Record<string, string> };
const NOTE = { "x-note": `<div data-box><slot></slot></div>` };
const SAID = { "x-said": `<i>so</i>` };
const CHIP = `<span contenteditable="false">@alice</span>`;
const BUILT: Record<string, Built> = {
  "no component at all": (w) => ({ body: `<div id="it" data-box><b id="piece">${w.join(" ")}</b></div>` }),
  "the words directly in the component": (w) => ({ body: `<x-note id="it">${w.join(" ")}</x-note>`, roots: NOTE }),
  "the words in an element in it": (w) => ({ body: `<x-note id="it"><b id="piece"${w === LONG ? ` title="${w.join(" ")}"` : ""}>${w.join(" ")}</b></x-note>`, roots: NOTE }),
  "a named slot": (w) => ({ body: `<x-note id="it"><p slot="text" id="piece">${w.join(" ")}</p></x-note>`, roots: { "x-note": `<slot></slot><div data-box><slot name="text"></slot></div>` } }),
  "two components": (w) => ({ body: `<x-card id="it"><b id="piece">${w.join(" ")}</b></x-card>`, roots: { "x-card": `<x-note><slot></slot></x-note>`, ...NOTE } }),
  "the shadow root of something in the editor": (w) => ({ body: `<div id="it" data-box><x-said></x-said></div>`, roots: { "x-said": `<style>i { color: red }</style><i>${w.join(" ")}</i>` } }),
  "the component itself": (w) => ({ body: `<x-note id="it" data-box><b id="piece">${w.join(" ")}</b></x-note>`, roots: { "x-note": `<section><slot></slot></section>` } }),
  "words of the component beside them": (w) => ({ body: `<x-note id="it">${w.join(" ")}</x-note>`, roots: { "x-note": `<div data-box><i>Note</i><slot></slot></div>` } }),
  "words over several pieces": (w) => ({ body: `<x-note id="it"><b>${w[0]}</b> <i id="piece">${w[1]}</i></x-note>`, roots: NOTE }),
  "a component between the words": (w) => ({ body: `<div id="it" data-box>${w[0]} <x-said></x-said>${w[1]}</div>`, roots: SAID }),
  "a component between the words in another": (w) => ({ body: `<x-note id="it">${w[0]} <x-said></x-said>${w[1]}</x-note>`, roots: { ...NOTE, ...SAID } }),
  "a component that does not show them": (w) => ({ body: `<div id="it" data-box><x-said><b id="piece">${w.join(" ")}</b></x-said></div>`, roots: SAID }),
  "a component in another that does not show them": (w) => ({ body: `<x-note id="it"><x-said><b id="piece">${w.join(" ")}</b></x-said></x-note>`, roots: { ...NOTE, ...SAID } }),
  "a line below another": (w) => ({ body: `<div id="it" data-box><p>First of all</p><p id="piece">${w.join(" ")}</p>Last</div>` }),
  "a line after a break, in a component": (w) => ({ body: `<x-note id="it">First of all<br>${w.join(" ")}<br>Last</x-note>`, roots: NOTE }),
  "beside a part that cannot be edited": (w) => ({ body: `<div id="it" data-box>${CHIP} ${w.join(" ")}</div>` }),
  "beside such a part, around a component, in another": (w) => ({ body: `<x-note id="it">${CHIP} ${w[0]} <x-said></x-said>${w[1]}</x-note>`, roots: { ...NOTE, ...SAID } }),
};

// What makes it an editor. The last two make one of the whole page.
const KINDS = ["an attribute", "an attribute on the slot", "an attribute on the component", "what Chrome tells the page", "designMode", "the page"] as const;
type Kind = (typeof KINDS)[number] | "nothing";
const isWholePage = (kind: Kind): boolean => kind === "designMode" || kind === "the page";

const PICKED: Record<string, string> = {
  "the piece": "#piece",
  "the component": "#it",
  "what is around it": "#around",
  "something else that says the same": "#again-Secret4471",
  "something named by the component": "#by-it",
  "something named by what is around it": "#by-around",
  "the whole page": "body",
};

// Puts it on the page, from nothing. False when it has no slot or no component that could be the editor.
const put = (built: ReturnType<Built>, kind: Kind, mode: "open" | "closed", words: Words): Promise<boolean> =>
  page.evaluate(
    ({ body, roots = {}, kind, mode, said }) => {
      document.designMode = "off";
      document.body.removeAttribute("contenteditable");
      const at = document.getElementById("at")!;
      at.innerHTML = `<form id="around">To ${body} now</form>
        <p id="again-Secret4471" title="${said}" style="color:#bbb">You wrote ${said} today</p>
        <button id="by-it" aria-labelledby="it">x</button><button id="by-around" aria-labelledby="around">x</button>`;
      let box: Element | null = null;
      let host: Element | null = null;
      const open = (scope: ParentNode, around: Element | null): void => {
        const found = scope.querySelector("[data-box]");
        if (found) [box, host] = [found, around];
        for (const [name, inner] of Object.entries(roots)) {
          for (const el of scope.querySelectorAll(name)) {
            const root = el.attachShadow({ mode });
            root.innerHTML = inner;
            open(root, el);
          }
        }
      };
      open(at, null);
      const editor = (box ?? at) as HTMLElement;
      const slot = editor.childNodes.length === 1 && editor.firstElementChild instanceof HTMLSlotElement ? editor.firstElementChild : null;
      if (kind === "an attribute") editor.setAttribute("contenteditable", "true");
      if (kind === "an attribute on the slot") {
        if (!slot) return false;
        editor.replaceWith(slot);
        slot.setAttribute("contenteditable", "true");
      }
      if (kind === "an attribute on the component") {
        if (!host) return false;
        (host as Element).setAttribute("contenteditable", "true");
      }
      if (kind === "what Chrome tells the page") Object.assign(editor, { editContext: new (globalThis as unknown as { EditContext: new (o: object) => object }).EditContext({ text: said }) });
      if (kind === "designMode") document.designMode = "on";
      if (kind === "the page") document.body.contentEditable = "true";
      return true;
    },
    { ...built, kind, mode, said: words.join(" ") },
  );

// Everything that leaves the page for each of these picks, and for a check of the page as a whole.
const said = async (): Promise<Record<string, string>> =>
  JSON.parse(
    (await loupe(`(async () => {
      const said = {};
      for (const [name, selector] of Object.entries(${JSON.stringify(PICKED)})) {
        const el = document.querySelector(selector);
        if (el) said[name] = JSON.stringify(await __loupe.inspect(el));
      }
      said["a check of the page"] = JSON.stringify(await __loupe.audit());
      return JSON.stringify(said);
    })()`)) as string,
  ) as Record<string, string>;
const heldIn = (all: Record<string, string>, words: Words): string[] => Object.entries(all).filter(([, text]) => words.some((word) => text.includes(word))).map(([name]) => name);

// What does not have the words either when it is no editor. HTML has nothing of a shadow root, and nothing is named
// by words that are not shown, as far as axe can see that.
const NAMED = ["something named by the component", "something named by what is around it"];
const NEVER: Record<string, Record<"open" | "closed", string[]>> = {
  "the shadow root of something in the editor": { open: ["the component", "what is around it"], closed: ["the component", "what is around it", ...NAMED] },
  "a component that does not show them": { open: NAMED, closed: [] },
  "a component in another that does not show them": { open: NAMED, closed: [] },
};

// A form answers with its field of that name, so "form.remove" is an <input> there.
it("a form in an editor with a field called remove goes like everything else in it", async () => {
  await put({ body: `<div id="it" data-box>${LONG.join(" ")}</div>` }, "an attribute", "open", LONG);
  // Not in the HTML, because that has no form in a form.
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.append(Object.assign(document.createElement("input"), { name: "remove" }));
    document.getElementById("it")!.append(form);
  });
  expect(heldIn(await said(), LONG)).toEqual([]);
});

// Like Monaco: Chrome tells the page what is typed, and the page draws it somewhere else.
it("what an editor says it holds is looked for, also when nothing of it is in there", async () => {
  await put({ body: `<canvas id="it" data-box></canvas>` }, "what Chrome tells the page", "open", LONG);
  expect(heldIn(await said(), LONG)).toEqual([]);
});

// Each has its words twice, where they are written and where they are shown.
it("many components in each other in an editor take no longer than a few", async () => {
  const deep = (n: number): string => (n ? `<x-deep>${deep(n - 1)}</x-deep>` : LONG.join(" "));
  await put({ body: `<div id="it" data-box>${deep(30)}</div>`, roots: { "x-deep": `<b><slot></slot></b>` } }, "an attribute", "open", LONG);
  expect(heldIn(await said(), LONG)).toEqual([]);
});

/** What a pick of each marked element says. */
const pieces = async (): Promise<string[]> =>
  JSON.parse((await loupe(`Promise.all([...document.querySelectorAll("[data-piece]")].map((el) => __loupe.inspect(el).then((p) => p.text ?? ""))).then(JSON.stringify)`)) as string) as string[];

// A page needs such words itself. All that somebody typed is looked for, also when it is one word.
it.each([["of several lines", "Overview\nThe second line", "Overview"], ["and nothing else", "Overview", ""]])("one plain word %s is only a copy when it is all of it", async (_name, value, left) => {
  await put({ body: `<textarea id="it">${value}</textarea><button id="piece">Overview</button><i id="more">The second line</i>` }, "nothing", "open", LONG);
  const [button, line] = JSON.parse((await loupe(`Promise.all(["#piece", "#more"].map((s) => __loupe.inspect(document.querySelector(s)).then((p) => p.text ?? ""))).then(JSON.stringify)`)) as string) as string[];
  expect([button, line]).toEqual([left, value.includes("second") ? "" : "The second line"]);
});

it.each(["Overview\u200b", "\u200bOverview", "Over\u200bview", "Over\ufeffview"])("a sign without a width makes one plain word nothing more (%j)", async (word) => {
  await put({ body: `<div contenteditable="true"><p>${word}</p><p>The second line</p></div><button data-piece>Overview</button><i data-piece>The second line</i>` }, "nothing", "open", LONG);
  expect(await pieces()).toEqual(["Overview", ""]);
});

it.each([
  ["of one word", `<div contenteditable="false"><button>Copy</button></div><p>My draft note</p>`, { Copy: true, "My draft note": false }],
  ["of two words", `<div contenteditable="false"><button>Copy code</button></div><p>My draft note</p>`, { "Copy code": true, "My draft note": false }],
  ["with something to type in", `<div contenteditable="false">Page header <div contenteditable="true">Secret 4471</div></div><p>Body</p>`, { "Page header": true, "Secret 4471": false }],
  ["that somebody also wrote", `<div contenteditable="false"><button>Copy code</button></div><p>Copy code</p><p>My draft note</p>`, { "Copy code": false }],
  ["in the middle of a line", `<p>Ask ${CHIP} about it</p><p>My draft note</p>`, { "Ask @alice about it": false, "Ask about it": false, "@alice": true }],
  ["next to another", `<p><span contenteditable="false">Copy</span> <span contenteditable="false">code</span></p><p>My draft note</p>`, { "Copy code": true, "My draft note": false }],
  ["that is a hint, with nothing typed", `<p><span contenteditable="false">Write a comment</span><span>\ufeff<br></span></p>`, { "Write a comment": true }],
  ["above an empty piece of code", `<div contenteditable="false"><button>Copy code</button></div><pre><code><br></code></pre>`, { "Copy code": true }],
  ["around something empty to type in", `<div contenteditable="false">Page header <div contenteditable="true"><br></div></div>`, { "Page header": true }],
  ["that a component draws", `<div contenteditable="false"><x-said></x-said></div><p>My draft note</p>`, { "Copy code": true, "My draft note": false }],
])("a label in an editor that cannot be edited is the site's: one %s", async (_name, editor, stays) => {
  const pieced = Object.keys(stays).map((words) => `<button data-piece>${words}</button>`).join("");
  await put({ body: `<div contenteditable="true">${editor}</div>${pieced}`, roots: { "x-said": "<b>Copy code</b>" } }, "nothing", "open", LONG);
  expect(await pieces()).toEqual(Object.entries(stays).map(([words, isThere]) => (isThere ? words : "")));
  expect(await isPictureWaiting()).toBe(true); // nobody can say what such an editor shows
});

it.each([["a field", (v: string) => `<textarea>${v}</textarea>`], ["an editor", (v: string) => `<div contenteditable="true">${v}</div>`]])("the signs loupe reads by are nothing in %s", async (_name, editor) => {
  await put({ body: `${editor("&#1;Secret 4471&#2;")}<button data-piece>Secret 4471</button>` }, "nothing", "open", LONG);
  expect(await pieces()).toEqual([""]);
});

it("a line with only signs in it is no copy of anything", async () => {
  await put({ body: `<textarea id="it">start here\n});\n---</textarea><button id="piece" onclick="go(() => {});">Go --- now</button>` }, "nothing", "open", LONG);
  expect(JSON.parse((await loupe(`__loupe.inspect(document.querySelector("#piece")).then((p) => [p.text, p.outerHTML]).then(JSON.stringify)`)) as string)).toEqual(["Go --- now", expect.stringContaining(`onclick="go(() =&gt; {});"`)]);
});

it("a style in a component is no word of the editor around it", async () => {
  await put({ body: `<div data-box><x-said></x-said></div><button id="piece">Overview</button>`, roots: { "x-said": `<style>i { color: red }</style><i>Overview</i>` } }, "an attribute", "open", LONG);
  expect(await loupe(`__loupe.inspect(document.querySelector("#piece")).then((p) => p.text ?? "")`)).toBe("");
});

describe.each(["open", "closed"] as const)("what is typed in an editor leaves the page nowhere, and a picture waits, with an %s shadow root", (mode) => {
  let ran = 0;
  it.each(Object.keys(BUILT))("%s", async (name) => {
    // Without an editor these are the site's own words. Every pick has them, and a picture does not wait.
    await put(BUILT[name]!(LONG), "nothing", mode, LONG);
    const plain = await said();
    expect(heldIn(plain, LONG)).toEqual(Object.keys(plain).filter((pick) => !NEVER[name]?.[mode].includes(pick)));
    expect(await isPictureWaiting()).toBe(false);
    const wrong: string[] = [];
    for (const kind of KINDS) {
      if (!(await put(BUILT[name]!(LONG), kind, mode, LONG))) continue;
      const all = await said();
      wrong.push(...heldIn(all, LONG).map((pick) => `${kind}: ${pick}`));
      if (!(await isPictureWaiting())) wrong.push(`${kind}: a picture does not wait`);
      // What the site wrote around it is still there.
      if (!isWholePage(kind) && !all["what is around it"]!.includes("To now")) wrong.push(`${kind}: the site's own words are gone`);
      await put(BUILT[name]!(SHORT), kind, mode, SHORT);
      // Not in what repeats them, because they are too short to be looked for.
      const { "something else that says the same": _again, "the whole page": _page, ...short } = await said();
      wrong.push(...heldIn(short, SHORT).map((pick) => `${kind}, one letter: ${pick}`));
      if (!(await isPictureWaiting())) wrong.push(`${kind}, one letter: a picture does not wait`);
      ran++;
    }
    expect(wrong).toEqual([]);
  });
  // Each of the 17 with an attribute, the context, designMode and the page, and those that have a slot or a component too.
  it("went through all of them", () => expect(ran).toBe(17 * 4 + 8 + 11));
});
