import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { probeFocus } from "../src/focus-probe";
import { loadChecks } from "../src/browser";
import { page as html } from "./helpers/serve";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

// Controls with the same class, so each one has to be judged on its own.
const CSS = `
  button, a, input { display: block; font-size: 16px; padding: 12px 20px; margin: 60px 10px; border: 0; background: #eee; color: #111; }
  :focus { outline: none; }
  #outline:focus-visible { outline: 3px solid #2563eb; }
  #background:focus-visible { background: #fde047; }
  #underline:focus-visible { border-bottom: 2px solid #2563eb; }
  #wrapper:focus-within { box-shadow: 0 0 0 3px #2563eb; }
  #slow { transition: box-shadow .4s; } #slow:focus-visible { box-shadow: 0 0 0 3px #2563eb; }
  #color { transition: none; }`;

it("flags only the controls that look the same when focused", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.setContent(
    html(
      `<button class="b" id="outline">Outline</button><button class="b" id="background">Background</button><button class="b" id="underline">Underline</button>
       <div id="wrapper"><button class="b" id="wrapped">Ring on the wrapper</button></div><button class="b" id="slow">Slow ring</button>
       <button class="b" id="bad">Nothing</button><a href="/x" id="badlink">Nothing either</a>${["text", "email", "number", "password", "search", "tel", "url"].map((type) => `<input type="${type}" aria-label="${type}" id="${type}">`).join("")}<button class="b" id="last">Nothing at the end</button>`,
      CSS,
    ),
  );
  const { probes, skipped } = await probeFocus(page, await loadChecks(page));
  expect(probes.filter((p) => !p.changed).map((p) => p.selector)).toEqual(["#bad", "#badlink", "#last"]);
  expect(probes).toHaveLength(15);
  expect(skipped).toBeNull();
  await page.close();
});

it("stops after a set number of controls and says so", async () => {
  const page = await browser.newPage();
  await page.setContent(html(Array.from({ length: 30 }, (_, i) => `<button id="b${i}">${i}</button>`).join("")));
  const { probes, skipped } = await probeFocus(page, await loadChecks(page));
  expect(probes).toHaveLength(20);
  expect(skipped).toBe("Keyboard focus after the first 20 controls.");
  await page.close();
});

const probe = async (body: string, script = "0") => {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.setContent(html(body, CSS));
  await page.evaluate(script);
  const { probes, skipped } = await probeFocus(page, await loadChecks(page));
  await page.close();
  return { order: probes.map((p) => p.selector), unchanged: probes.filter((p) => !p.changed).map((p) => p.selector), skipped };
};

it("starts at the top, also when the page has put focus further down, and when that is before a frame", async () => {
  const found = await probe(`<button id="bad">Nothing</button><button id="t" tabindex="2">First</button><input id="mid" aria-label="Email"><button id="last">Last</button>`, `document.querySelector("#mid").focus()`);
  expect(found).toEqual({ order: ["#t", "#bad", "#mid", "#last"], unchanged: ["#t", "#bad", "#last"], skipped: null });
  const framed = await probe(`<button id="bad">Nothing</button><input id="mid" aria-label="Email"><iframe title="ad" srcdoc="<button>1</button><button>2</button>"></iframe>`, `document.querySelector("#mid").focus()`);
  expect(framed).toEqual({ order: ["#bad", "#mid"], unchanged: ["#bad"], skipped: null });
});

it("starts at the top of an open dialog", async () => {
  const found = await probe(`<button id="behind">x</button><dialog id="d"><button id="a">a</button><button id="b">b</button></dialog>`, `document.querySelector("#d").showModal()`);
  expect(found).toEqual({ order: ["#a", "#b"], unchanged: ["#a", "#b"], skipped: null });
});

it("says what it did not reach when a field keeps the Tab key for itself", async () => {
  const found = await probe(`<button id="a">a</button><textarea id="code" aria-label="Code"></textarea><button id="b">b</button><button id="c">c</button>`, `document.querySelector("#code").addEventListener("keydown", (e) => e.key === "Tab" && e.preventDefault())`);
  expect(found).toEqual({ order: ["#a", "#code"], unchanged: ["#a"], skipped: "Keyboard focus on 2 controls that the Tab key did not reach." });
});

it("compares a text field like any other control when it shows no cursor", async () => {
  const found = await probe(
    `<input id="clear" aria-label="a" style="caret-color:transparent"><input id="faint" aria-label="b" style="color:transparent"><input id="fixed" aria-label="c" readonly>
     <div id="note" contenteditable="true" style="caret-color:rgba(0,0,0,0)">x</div><input id="ring" aria-label="d" class="ring" style="caret-color:transparent"><input id="normal" aria-label="e"><style>.ring:focus-visible{outline:3px solid #2563eb}</style>`,
  );
  expect(found.unchanged).toEqual(["#clear", "#faint", "#fixed", "#note"]);
});
