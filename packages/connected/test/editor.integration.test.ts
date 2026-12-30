import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrowserContext, Page } from "playwright";
import { openBrowser, scriptOf } from "./helpers/extension";
import { page as html, serve, type Site } from "./helpers/serve";

// What somebody types in an editor leaves the page nowhere, however the editor is built. This runs as loupe's own
// script in the extension, because only there can it look into a closed web component.
let site: Site;
let context: BrowserContext;
let page: Page;
let loupe: (expression: string) => Promise<unknown>;
beforeAll(async () => {
  site = await serve({ "/note": html(`<div id="at"></div>`) });
  context = await openBrowser();
  page = await context.newPage();
  await page.goto(`${site.url}/note?find=Secret+4471`);
  loupe = await scriptOf(page);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(`chrome.tabs.query({ url: "*://*/note*" }).then(([tab]) => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }))`);
});
afterAll(async () => {
  await context?.close();
  await site?.close();
});

const LONG = ["Secret", "4471"] as const;
// Too short to be looked for anywhere else on the page. Only the editor itself says that they are typed.
const SHORT = ["\u0416", "\u0429"] as const;
type Words = readonly [string, string];
const ON = `contenteditable="true"`;
// The HTML on the page, and by name what is in the shadow root of each component. `edit` is what makes it an editor.
type Built = (edit: string, words: Words) => { body: string; roots: Record<string, string> };
const BUILT: Record<string, Built> = {
  "the words directly in the component": (edit, w) => ({ body: `<x-note id="it">${w.join(" ")}</x-note>`, roots: { "x-note": `<div ${edit}><slot></slot></div>` } }),
  "the words in an element in it": (edit, w) => ({ body: `<x-note id="it"><b id="piece"${w === LONG ? ` title="${w.join(" ")}"` : ""}>${w.join(" ")}</b></x-note>`, roots: { "x-note": `<div ${edit}><slot></slot></div>` } }),
  "a named slot": (edit, w) => ({ body: `<x-note id="it"><p slot="text" id="piece">${w.join(" ")}</p></x-note>`, roots: { "x-note": `<slot></slot><div ${edit}><slot name="text"></slot></div>` } }),
  "two components": (edit, w) => ({ body: `<x-card id="it"><b id="piece">${w.join(" ")}</b></x-card>`, roots: { "x-card": `<x-note><slot></slot></x-note>`, "x-note": `<div ${edit}><slot></slot></div>` } }),
  "the shadow root of something in the editor": (edit, w) => ({ body: `<div id="it" ${edit}><x-said></x-said></div>`, roots: { "x-said": `<style>i { color: red }</style><i>${w.join(" ")}</i>` } }),
  "the component itself": (edit, w) => ({ body: `<x-note id="it" ${edit}><b id="piece">${w.join(" ")}</b></x-note>`, roots: { "x-note": `<section><slot></slot></section>` } }),
  "words of the component beside them": (edit, w) => ({ body: `<x-note id="it">${w.join(" ")}</x-note>`, roots: { "x-note": `<div ${edit}><i>Note</i><slot></slot></div>` } }),
  "a component between the words": (edit, w) => ({ body: `<div id="it" ${edit}>${w[0]} <x-said></x-said>${w[1]}</div>`, roots: { "x-said": `<i>so</i>` } }),
  "a component that does not show them": (edit, w) => ({ body: `<div id="it" ${edit}><x-said><b id="piece">${w.join(" ")}</b></x-said></div>`, roots: { "x-said": `<i>so</i>` } }),
  "words over several pieces": (edit, w) => ({ body: `<x-note id="it"><b>${w[0]}</b> <i id="piece">${w[1]}</i></x-note>`, roots: { "x-note": `<div ${edit}><slot></slot></div>` } }),
};
const PICKED: Record<string, string> = {
  "the piece": "#piece",
  "the component": "#it",
  "what is around it": "#around",
  "something else that says the same": "#again-Secret4471",
  "something named by the component": "#by-it",
  "something named by what is around it": "#by-around",
  "the whole page": "body",
};

// Everything that leaves the page for this pick, and then for a check of the page as a whole.
async function saidOf(built: ReturnType<Built>, mode: "open" | "closed", again: string): Promise<Record<string, string>> {
  await page.evaluate(
    ({ body, roots, mode, again }) => {
      const open = (scope: ParentNode): void => {
        for (const [name, inner] of Object.entries(roots)) {
          for (const el of scope.querySelectorAll(name)) {
            const root = el.attachShadow({ mode });
            root.innerHTML = inner;
            open(root);
          }
        }
      };
      const at = document.getElementById("at")!;
      at.innerHTML = `<form id="around">To ${body} now</form>
        <p id="again-Secret4471" title="${again}" style="color:#bbb">You wrote ${again} today</p>
        <button id="by-it" aria-labelledby="it">x</button><button id="by-around" aria-labelledby="around">x</button>`;
      open(at);
    },
    { ...built, mode, again },
  );
  const said: Record<string, string> = {};
  for (const [name, selector] of Object.entries(PICKED)) {
    const one = `document.querySelector(${JSON.stringify(selector)})`;
    if (await loupe(`Boolean(${one})`)) said[name] = (await loupe(`__loupe.inspect(${one}).then(JSON.stringify)`)) as string;
  }
  said["a check of the page"] = (await loupe(`__loupe.audit().then(JSON.stringify)`)) as string;
  return said;
}
const heldIn = (said: Record<string, string>, words: Words): string[] => Object.entries(said).filter(([, text]) => words.some((word) => text.includes(word))).map(([name]) => name);

// What does not have the words either when it is no editor. HTML has nothing of a shadow root, and nothing is named
// by words that are not shown, as far as axe can see that.
const NAMED = ["something named by the component", "something named by what is around it"];
const NEVER: Record<string, Record<"open" | "closed", string[]>> = {
  "the shadow root of something in the editor": { open: ["the component", "what is around it"], closed: ["the component", "what is around it", ...NAMED] },
  "a component that does not show them": { open: NAMED, closed: [] },
};

describe.each(["open", "closed"] as const)("what is typed in an editor leaves the page nowhere, with an %s shadow root", (mode) => {
  it.each(Object.keys(BUILT))("%s", async (name) => {
    const again = LONG.join(" ");
    const said = await saidOf(BUILT[name]!(ON, LONG), mode, again);
    expect(heldIn(said, LONG)).toEqual([]);
    // What the site wrote around it is still there.
    expect(said["what is around it"]).toContain("To now");
    // Without an editor these are the site's own words, and every pick has them.
    const plain = await saidOf(BUILT[name]!("", LONG), mode, again);
    expect(heldIn(plain, LONG)).toEqual(Object.keys(plain).filter((pick) => !NEVER[name]?.[mode].includes(pick)));
    expect(heldIn(await saidOf(BUILT[name]!(ON, SHORT), mode, "nothing"), SHORT)).toEqual([]);
  });
});
