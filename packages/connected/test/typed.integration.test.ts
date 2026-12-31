import { afterAll, beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { bundledExtensionDir } from "../src/extension-install";
import { page as html } from "./helpers/serve";

// The one question before a picture: is anything typed here? The script is the one every frame gets.
let browser: Browser;
let page: Page;
const SCRIPT = readFileSync(`${bundledExtensionDir()}/typed.js`, "utf8");
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(() => browser?.close());

const ask = (): Promise<unknown> => page.evaluate(SCRIPT);
async function isTyped(body: string, script = "0"): Promise<unknown> {
  // A new document, because what a script does to one stays when its HTML is replaced.
  await page.goto("about:blank");
  await page.setContent(html(body));
  await page.evaluate(script);
  return ask();
}
const shadow = (inner: string, light = ""): string => `<x-a>${light}</x-a><script>document.querySelector("x-a").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(inner)}</script>`;

// Each with something in it, and the same without.
it.each<[string, (v: string) => string, string, string]>([
  ["a field", (v) => `<input value="${v}">`, "x", ""],
  ["one space in it", (v) => `<input value="${v}">`, " ", ""],
  ["a password", (v) => `<input type="password" value="${v}">`, "x", ""],
  ["a number", (v) => `<input type="number" value="${v}">`, "4", ""],
  ["a date", (v) => `<input type="date" value="${v}">`, "2026-12-30", ""],
  ["a kind of field that does not exist", (v) => `<input type="card" value="${v}">`, "x", ""],
  ["a text area", (v) => `<textarea>${v}</textarea>`, "x", ""],
  ["a field that nobody can change", (v) => `<input readonly value="${v}"><input disabled value="${v}">`, "x", ""],
  ["a field that is not displayed", (v) => `<form style="display:none"><input value="${v}"></form>`, "x", ""],
  ["a field that is faded out", (v) => `<input style="opacity:0" value="${v}">`, "x", ""],
  ["a field far from the window", (v) => `<input style="position:absolute;left:-9999px" value="${v}"><p style="margin-top:9000px"><input value="${v}"></p>`, "x", ""],
  ["a field without a size", (v) => `<input style="width:0;height:0;border:0;padding:0" value="${v}">`, "x", ""],
  ["a field in a web component", (v) => shadow(`<input value="${v}">`), "x", ""],
  ["a field in a form with one called matches", (v) => `<form><input name="matches"><input name="value" value="${v}"></form>`, "x", ""],
  ["an editor", (v) => `<div contenteditable="true">${v}</div>`, "x", ""],
  ["an editor for plain text", (v) => `<div contenteditable="plaintext-only">${v}</div>`, "x", ""],
  ["an editor with empty lines", (v) => `<div contenteditable="true">${v}</div>`, "<p>a</p><p><br></p>", "<p><br></p><div><br></div>"],
  ["the way Slate marks an empty line", (v) => `<div contenteditable="true"><div><span data-slate-node="text"><span>${v}</span></span></div></div>`, "a", "\ufeff<br>"],
  ["a picture in an editor", (v) => `<div contenteditable="true"><p>${v}</p></div>`, `<img src="data:,">`, "\u200b"],
  ["a list in an editor", (v) => `<div contenteditable="true">${v}</div>`, "<ul><li><br></li></ul>", "<p></p>"],
  ["a word that cannot be edited in an editor", (v) => `<div contenteditable="true"><p>${v}</p></div>`, `<span contenteditable="false">@Jane</span>`, "<br>"],
  ["a slot that is an editor", (v) => shadow(`<slot contenteditable="true"></slot>`, v), "x", "<p><br></p>"],
  ["an editor around a slot", (v) => shadow(`<div contenteditable="true"><slot></slot></div>`, v), "x", "<p><br></p>"],
  ["a component that is an editor", (v) => shadow("<div><slot></slot></div>", v).replace("<x-a", `<x-a contenteditable="true"`), "x", ""],
  ["words that an editor holds and does not show", (v) => shadow(`<div contenteditable="true"><slot name="text"></slot></div>`, `<p slot="text">${v}</p>`), "x", "<br>"],
  ["a heading that is an editor", (v) => `<h2 contenteditable="true">${v}</h2>`, "x", ""],
])("%s counts when there is something in it, and only then", async (_name, body, full, empty) => {
  expect([await isTyped(body(full)), await isTyped(body(empty))]).toEqual([true, false]);
});

it("words that a component shows in an editor count, though they are not in the text of the editor", async () => {
  const component = `document.querySelector("span").attachShadow({ mode: "open" }).append("@Jane")`;
  expect([await isTyped(`<div contenteditable="true"><p><span></span></p></div>`), await isTyped(`<div contenteditable="true"><p><span></span></p></div>`, component)]).toEqual([false, true]);
});

it("a page that is an editor as a whole counts when there is a word in it", async () => {
  expect(await isTyped("Dear")).toBe(false);
  await page.evaluate(`document.designMode = "on"`);
  expect(await ask()).toBe(true);
  await page.evaluate(`document.body.innerHTML = "<p><br></p>"`);
  expect(await ask()).toBe(false);
});

it("what only a person or Chrome can put into a field counts too: half a date, a number that is none, a file, a password that was filled in", async () => {
  for (const [body, keys] of [[`<input id="t" type="date">`, "41"], [`<input id="t" type="number">`, "4e"]] as const) {
    expect(await isTyped(body)).toBe(false);
    await page.focus("#t");
    await page.keyboard.type(keys);
    expect([body, await page.inputValue("#t"), await ask()]).toEqual([body, "", true]);
  }
  expect(await isTyped(`<input id="t" type="file">`)).toBe(false);
  await page.setInputFiles("#t", { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  expect(await ask()).toBe(true);
  // Its value is empty to every script until somebody touches the page.
  expect(await isTyped(`<input id="t" type="password">`)).toBe(false);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#t" });
  await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["autofill"] });
  expect([await page.inputValue("#t"), await ask()]).toEqual(["", true]);
  await cdp.detach();
});

it.each([
  ["what a person chooses", `<input type="checkbox" checked><input type="radio" checked><input type="range" value="40"><input type="color" value="#ff0000"><select><option>Florida</option></select>`],
  ["buttons", `<input type="submit" value="Send"><input type="button" value="Add"><input type="reset" value="Clear"><input type="image" src="data:," alt="Go" value="1"><button value="x">Go</button>`],
  ["a word about what to type", `<input placeholder="City"><textarea placeholder="Message"></textarea>`],
  ["a hidden field", `<input type="hidden" value="token">`],
  // Libraries for lists to choose from keep the choice in a field like these, for the form.
  ["the field MUI keeps for itself", `<input aria-hidden="true" tabindex="-1" style="position:absolute;inset:0;width:100%;opacity:0;pointer-events:none" value="active">`],
  // A field that grows with its text has a second one to measure with, and that is never empty.
  ["the field that MUI measures with", `<textarea></textarea><textarea aria-hidden="true" readonly tabindex="-1" style="visibility:hidden;position:absolute;overflow:hidden;height:0;top:0;left:0;width:100%">x</textarea>`],
  ["the field that Ant Design measures with", `<textarea></textarea><textarea aria-hidden="true" tab-index="-1" style="visibility:hidden;position:absolute;height:0;pointer-events:none"> </textarea>`],
])("%s does not count", async (_name, body) => {
  expect(await isTyped(body)).toBe(false);
});

// Google's sign-in page has one like the last three, for the password that Chrome or another program fills in.
it("a field that is only out of reach in part counts, and so does one that is kept for a password", async () => {
  const kept = `aria-hidden="true" tabindex="-1"`;
  for (const extra of [`aria-hidden="true"`, `tabindex="-1"`, kept, `${kept} style="display:none"`, `${kept} style="visibility:hidden"`, `${kept} style="position:absolute;width:1px;height:1px;padding:0;border:0;clip-path:inset(50%)"`]) {
    expect([extra, await isTyped(`<input ${extra} value="x">`)]).toEqual([extra, true]);
  }
  for (const extra of [`aria-hidden="true"`, `style="visibility:hidden"`]) expect([extra, await isTyped(`<textarea ${extra}>x</textarea>`)]).toEqual([extra, true]);
});

// Monaco and editors that draw on a canvas are told what is typed this way, and nothing else says what they hold.
it.each(["div", "canvas"])("a %s that Chrome sends typing to counts, whatever it says it holds", async (tag) => {
  expect(await isTyped(`<${tag} id="t"></${tag}>`)).toBe(false);
  await page.evaluate(`document.getElementById("t").editContext = new EditContext()`);
  expect(await ask()).toBe(true);
});

it("a page counts when it holds a frame of another extension, wherever that is, or when loupe itself fails", async () => {
  const frame = `<iframe src="chrome-extension://abcdefghijklmnopabcdefghijklmnop/list.html"></iframe>`;
  expect([await isTyped(frame), await isTyped(shadow(frame)), await isTyped(`<iframe src="/x"></iframe><iframe></iframe><object data="/x"></object><embed src="/x">`)]).toEqual([true, true, false]);
  expect(await isTyped("<p>x</p>", `Element.prototype.matches = () => { throw new Error("no") }`)).toBe(true);
});
