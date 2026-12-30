import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import type { BrowserContext, Page, Worker } from "playwright";
import { PNG } from "pngjs";
import { fitWindow, openBrowser, openPanel, Popover, scriptOf } from "./helpers/extension";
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
  "a style that keeps it from fading": `<style>#keep{opacity:1!important;visibility:visible!important}</style>${field("", `id="keep"`)}`,
  "a part of a date": `<input type="date" class="part" data-type="{p}" style="${BOX}">`,
  "a number that is none": `<input type="number" class="part" data-type="{n}e" style="${BOX}">`,
  "a chosen file": `<input type="file" style="${BOX}">`,
  // The way many code fields are made: the letters are in an element behind or over a clear field.
  "words in colors behind a clear field": `<div style="position:relative;width:300px"><pre style="position:absolute;inset:0;margin:0;font:26px Arial;pointer-events:none"><b style="color:#c00">{v}</b><br></pre><textarea style="${BOX}position:relative;color:transparent;background:none">{v}</textarea></div>`,
  "words in colors with the numbers of the lines": `<div style="position:relative;width:300px;height:40px;overflow:hidden;font:26px Arial"><pre aria-hidden="true" style="margin:0;font:inherit;pointer-events:none"><i>1</i> <b style="color:#c00">{v}</b><br></pre><textarea style="position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0;margin:0;font:inherit;background:none;-webkit-text-fill-color:transparent">{v}</textarea></div>`,
  "a code in boxes under a clear field": `<div style="position:relative;display:flex;width:300px;height:40px;font:26px Arial"><div style="display:flex">{boxes}</div><div style="position:absolute;inset:0;pointer-events:none"><input style="position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0;color:transparent;background:transparent" value="{v}"></div></div>`,
  "a code in boxes under a field that is faded out": `<div style="position:relative;width:300px;height:40px;border:2px solid #888;font:26px Arial"><div style="display:flex">{boxes}</div><input style="position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;opacity:.01" value="{v}"></div>`,
  "a code in boxes under a field in a box that is faded out": `<div style="position:relative;width:300px;height:40px;font:26px Arial"><div style="display:flex">{boxes}</div><div style="position:absolute;inset:0;opacity:0"><input style="width:100%;height:100%;box-sizing:border-box" value="{v}"></div></div>`,
  "an item of a list that can be edited": `<ul style="margin:0;padding:0;list-style:none"><li contenteditable="true" style="${BOX}color:#c00">{v}</li></ul>`,
};
// Where the page shows what was typed outside the field, and what each is built like. Three letters or more.
const OVER = "position:absolute;inset:0;width:100%;height:100%;box-sizing:border-box;border:0;margin:0;padding:0;font:inherit;";
const inPlace = (inner: string, style = ""): string => `<div style="position:relative;width:300px;height:40px;font:26px Arial;${style}">${inner}</div>`;
const boxes = `<div style="display:flex">{boxes}</div>`;
const COPIED: Record<string, string> = {
  "a field that is faded out two boxes up": inPlace(`${boxes}<div style="position:absolute;inset:0;opacity:0"><div style="height:100%"><input style="${OVER}" value="{v}"></div></div>`),
  // The way a well known library builds its text field.
  "a text field that is faded out as a whole": inPlace(`${boxes}<div class="root" style="position:absolute;inset:0;opacity:0;display:inline-flex;flex-direction:column"><div style="position:relative;display:inline-flex;height:100%"><input style="flex:1;border:0;font:inherit;padding:0 14px" value="{v}"><fieldset style="position:absolute;inset:-5px 0 0;margin:0"><legend><span>x</span></legend></fieldset></div></div>`),
  "a web component that is faded out": inPlace(`${boxes}<x-field style="position:absolute;inset:0;opacity:0"></x-field>`),
  "a field in a slot of one that is faded out": inPlace(`${boxes}<x-slot style="position:absolute;inset:0"><input style="${OVER}" value="{v}"></x-slot>`),
  "words with a background of their own over a normal field": inPlace(`<textarea style="${OVER}resize:none">{v}</textarea><pre style="position:absolute;inset:0;margin:0;font:inherit;color:#c00;background:#fff;pointer-events:none">{v}</pre>`),
  "a clear field with a shadow that is clear too": inPlace(`<pre style="position:absolute;inset:0;margin:0;font:inherit;color:#c00">{v}</pre><textarea style="${OVER}color:transparent;background:none;text-shadow:0 0 1px transparent">{v}</textarea>`),
  "a field that cannot be seen under what it says": inPlace(`<pre style="margin:0;font:inherit;color:#c00">{v}</pre><textarea style="${OVER}visibility:hidden">{v}</textarea>`),
  "a tab with a preview, while the field is on another tab": `<div style="display:none"><textarea>{v}</textarea></div><article style="font:26px Arial"><p style="margin:0;color:#c00">{v}</p></article>`,
  "a greeting beside a normal field": `<div style="font:20px Arial"><input style="width:120px" value="{v}"> Hello <b style="color:#c00">{v}</b></div>`,
  "a word before it, far from its field": `<div style="font:26px Arial;color:#c00">Code: {v}</div><input style="position:absolute;left:-9999px;opacity:0" value="{v}">`,
  "a character that nobody sees in the middle": inPlace(`<pre style="margin:0;font:inherit;color:#c00">{split}</pre><textarea style="${OVER}color:transparent;background:none">{v}</textarea>`),
  "a wrapper without a box": inPlace(`${boxes}<x-island style="display:contents"><input style="${OVER}opacity:0" value="{v}"></x-island>`),
  "a suggestion after it": inPlace(`<span>{v}<i style="color:#999"> Main Street</i></span><input style="${OVER}color:transparent;background:none" value="{v}">`),
  "boxes far from the field": `<div style="font:26px Arial"><b>{boxes}</b></div><input style="position:absolute;left:-9999px;opacity:0" value="{v}">`,
  "room around it": inPlace(`<pre style="margin:0;font:inherit">{v}</pre><textarea style="position:absolute;left:8px;top:4px;width:200px;height:30px;border:0;font:inherit;color:transparent;background:none">{v}</textarea>`, "padding:0 8px;"),
  "a canvas": inPlace(`<canvas data-text="{v}" width="300" height="40"></canvas><input style="${OVER}color:transparent;background:none" value="{v}">`),
  "a card number in a form of its own": inPlace(`<span style="color:#c00">{dots}</span><input style="${OVER}opacity:0" value="{v}">`),
  "text that a style puts there": `<div class="grow" data-replicated="{v}" style="font:26px Arial;color:#c00"></div><input style="position:absolute;left:-9999px" value="{v}">`,
  "the name of a button": `<input type="button" value="Add {v}" style="font:20px Arial"><input style="position:absolute;left:-9999px" value="{v}">`,
  "an entry of a list": `<select style="font:20px Arial"><option>{v}</option></select><input style="position:absolute;left:-9999px" value="{v}">`,
  // The way react-bootstrap-typeahead completes what is typed: the gray rest is in a second field behind the first.
  "a suggestion in a field of its own": inPlace(`<div style="display:flex;flex:1;height:100%;position:relative"><input style="${OVER}position:relative;z-index:1;background:transparent" value="{v}"><input aria-hidden="true" readonly tabindex="-1" style="background-color:transparent;border:0;box-shadow:none;color:rgba(0,0,0,.54);font:inherit;left:0;pointer-events:none;position:absolute;top:0;width:100%" value="{v} Main Street"></div>`),
  // The way input-otp does it. Only the field itself takes the mouse.
  "a code in boxes that take no mouse, with dots": `<div style="position:relative;cursor:text;user-select:none;pointer-events:none;width:300px;height:40px;font:26px Arial"><div style="display:flex">{dots}</div><div style="position:absolute;inset:0;pointer-events:none"><input autocomplete="one-time-code" style="position:absolute;inset:0;width:calc(100% + 40px);clip-path:inset(0 40px 0 0);height:100%;display:flex;text-align:left;opacity:1;color:transparent;pointer-events:all;background:transparent;caret-color:transparent;border:0 solid transparent;outline:0 solid transparent;box-shadow:none;line-height:1;letter-spacing:-.5em;font-size:40px;font-family:monospace" value="{v}"></div></div>`,
  "a canvas over a field without a size": inPlace(`<canvas data-text="{v}" width="300" height="40"></canvas><input style="position:absolute;left:0;top:0;width:0;height:0;border:0;padding:0" value="{v}">`),
  "a card number over a field without letters": inPlace(`<span style="color:#c00">{dots}</span><input style="${OVER}font-size:0;background:none" value="{v}">`),
  "a faded field in a closed slot": inPlace(`<span style="color:#c00">{dots}</span><x-shut style="position:absolute;inset:0"><input style="${OVER}" value="{v}"></x-shut>`),
  // The gray box is as wide as its text, like the space that the page leaves for it.
  "an editor in a sentence": `<p style="margin:0;font:18px Arial">Dear <span contenteditable="true" style="color:#c00">{v}</span>, hello</p>`,
  "an image button without its image": `<input type="image" src="data:," alt="Pay {v}" style="font:20px Arial"><input style="position:absolute;left:-9999px" value="{v}">`,
  "a drawing that uses a text again": `<svg width="300" height="40" style="display:block"><defs><text id="ticket" y="28" font-size="26" fill="#c00">{v}</text></defs><use href="#ticket"/></svg><input style="position:absolute;left:-9999px" value="{v}">`,
};
const ROW = 46; // All of them have to fit in the window.
const CSS = `
  body{margin:0} .row{position:absolute;width:320px;height:${ROW}px;overflow:hidden}
  .slow{transition:all .6s} @keyframes paint{from,to{color:#c00;-webkit-text-fill-color:#c00;text-shadow:0 0 0 #c00}}
  .strong::selection{background:#ff0 !important} #strong::selection{color:#c00 !important;background:#ff0 !important}
  .chosen::selection{color:#c00;-webkit-text-fill-color:#c00;background:#ff0;text-shadow:1px 1px #00c}
  .when::-webkit-datetime-edit,.when::-webkit-datetime-edit-fields-wrapper,.when::-webkit-datetime-edit-text{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}
  .first::first-line{color:#c00;-webkit-text-fill-color:#c00;text-shadow:1px 1px #00c}`;

const VALUES = [
  { v: "4111 1111", n: "4111", d: "2026-12-29", t: "11:41", p: "41" },
  { v: "WQ", n: "7", d: "1987-03-05", t: "08:20", p: "7" },
];
// Each kind of page has two, as wide as each other, because nothing beside them may move.
const CODES = ["4829", "7153"];
function rowsOf(looks: Record<string, string>, values: { v: string }, other: string): string {
  const { v } = values;
  const all = { ...values, other, boxes: [...v].map((c) => `<span style="display:inline-block;width:30px;color:#c00">${c}</span>`).join(""), dots: [...v].join("\u00b7"), split: `${v.slice(0, 2)}\u200b${v.slice(2)}` };
  const fill = (html: string): string => Object.entries(all).reduce((s, [k, value]) => s.replaceAll(`{${k}}`, value), html);
  return Object.values(looks).map((html, i) => `<div class="row" style="left:${(i % 3) * 330}px;top:${Math.floor(i / 3) * ROW}px">${fill(html)}</div>`).join("");
}
function copied(which: number): string {
  return `<!doctype html><meta charset="utf-8"><style>${CSS} .grow::after{content:attr(data-replicated) " "}</style>${rowsOf(COPIED, { v: CODES[which]! }, "")}<script>
    document.querySelector("x-field").attachShadow({ mode: "closed" }).innerHTML = '<div style="height:100%"><input style="${OVER}" value="${CODES[which]!}"></div>';
    document.querySelector("x-slot").attachShadow({ mode: "open" }).innerHTML = '<div style="position:absolute;inset:0;opacity:0"><slot></slot></div>';
    document.querySelector("x-shut").attachShadow({ mode: "closed" }).innerHTML = '<div style="position:absolute;inset:0;opacity:0"><slot></slot></div>';
    for (const canvas of document.querySelectorAll("canvas")) { const pen = canvas.getContext("2d"); pen.font = "26px Arial"; pen.fillStyle = "#c00"; pen.fillText("${CODES[which]!}", 4, 30); }
  </script>`;
}
function painted(which: number, other: string): string {
  return `<!doctype html><meta charset="utf-8"><style>${CSS}</style>${rowsOf(PAINTED, VALUES[which]!, other)}<script>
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
const CLEAR = "position:absolute;left:0;top:0;height:40px;box-sizing:border-box;border:0;color:transparent;background:none;";
const button = `<button id="go" style="padding:20px">Go</button>`;
const canvas = (v: string, style: string, field: string): string => `<div style="position:relative;width:300px;height:40px;${style}"><canvas width="300" height="40"></canvas>${field}</div><script>const c = document.querySelector("canvas").getContext("2d"); c.font = "26px Arial"; c.fillText("${v}", 4, 30)</script>`;
const searchPage = `<!doctype html><style>body{font:16px Arial;margin:20px;width:600px}h2{font-size:18px;margin:16px 0 4px;color:#1a0dab}p{margin:0}</style><input value="blue lamp" style="font:18px Arial;width:300px;padding:8px"><p style="margin-top:12px">3 results for <b>blue lamp</b></p>${["A <em>blue lamp</em> for the desk", "Lamps in every color", "How to mend a <em>blue lamp</em>"].map((t) => `<div class="hit"><h2>${t}</h2><p class="about">Sold since 1998. The shade is made of steel, and the cable is two meters long.</p></div>`).join("")}`;

beforeAll(async () => {
  site = await serve((req, res) => {
    const url = new URL(req.url!, "http://x");
    const other = `http://localhost:${new URL(site.url).port}`;
    const html = (body: string): void => void res.writeHead(200, { "content-type": "text/html" }).end(body);
    const v = url.searchParams.get("v") ?? "4111 1111";
    switch (url.pathname) {
      case "/painted": return html(painted(Number(url.searchParams.get("which")), other));
      case "/copied": return html(copied(Number(url.searchParams.get("which"))));
      case "/framed": return html(framed(url.searchParams.get("v")!));
      case "/designed": return html(`<!doctype html><body style="font:26px Arial;color:#c00;margin:0">${url.searchParams.get("v")}<script>document.designMode="on"</script>`);
      case "/private": return html(`<!doctype html><body style="background:#c00"><input value="4111 1111">`);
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
      case "/insists": return html(`<!doctype html>${typed}${button}<x-pay></x-pay><script>document.querySelector("x-pay").attachShadow({ mode: "closed" }).innerHTML = '<input value="${v}" style="clip-path:none !important">'</script>`);
      case "/boxless": return html(`<!doctype html>${typed}${button}<div contenteditable="true" style="display:contents">4111 1111</div>`);
      case "/on-top": return html(`<!doctype html>${typed}${button}<div contenteditable="true">4111 1111<div popover id="note">4111 1111</div></div><script>document.getElementById("note").showPopover()</script>`);
      // In a frame nothing has to be hidden. It is gray as a whole.
      case "/framed-insists": return html(`<!doctype html>${typed}${button}<iframe src="${other}/insists?v=${v}" style="position:absolute;top:300px"></iframe>`);
      // A clear field over something that is no text, in a box with more in it, and one without any size.
      case "/drawn-in-more": return html(`<!doctype html>${button}${canvas(v, "padding:30px;", `<input style="${CLEAR}left:30px;top:30px;width:300px" value="${v}">`)}`);
      case "/drawn-small": return html(`<!doctype html>${button}${canvas(v, "", `<input style="${CLEAR}width:0;height:0;opacity:0" value="${v}">`)}`);
      case "/one-letter": return html(`<!doctype html>${button}<div style="position:relative;width:360px;padding:30px;font:20px Arial"><b>${v[0]}</b><input style="${CLEAR}left:30px;top:30px;width:40px" value="${v[0]}"></div>`);
      // Everything there is to see is what was typed.
      case "/only-a-copy": return html(`<!doctype html><input value="4111 1111" style="position:absolute;top:820px"><div style="font:26px Arial;position:absolute;inset:0">4111 1111</div>`);
      // A page made with a tool that puts a wrapper without a box around each part, with a code typed into one.
      case "/islands": return html(`<!doctype html>${button}<x-island style="display:contents"><form style="display:contents"><div style="position:absolute;top:300px;width:300px;height:40px;font:26px Arial"><b>4</b><b>8</b><input style="${CLEAR}width:300px" value="48"></div></form></x-island>`);
      case "/search": return html(searchPage);
      case "/attached": return html(`<!doctype html><div style="display:flex;margin:20px"><input value="${v}" style="font:18px Arial;width:200px;height:44px;box-sizing:border-box;border:1px solid #888"><button id="go" style="margin-left:-1px;position:relative;height:44px;border:1px solid #06c;background:#06c;color:#fff">Search</button></div>`);
      // Another page in a frame, with a list to choose from. Nobody can say what shows the choice.
      case "/framed-list": return html(`<!doctype html>${button}<input value="x" style="display:none"><iframe src="/list?v=${v}" style="position:absolute;top:300px;left:0;width:400px;height:200px"></iframe>`);
      case "/list": return html(`<!doctype html><div style="position:relative;width:300px;height:56px;padding:16px;box-sizing:border-box"><span>${v[0]} of 9</span><input style="position:absolute;inset:16px;opacity:0" value="${v[0]}"></div>`);
      // A payment form, with one frame for the card number and one that has nothing to do with it.
      case "/payment": return html(`<!doctype html><h2 id="go">Pay for your order</h2><iframe id="number" src="${other}/framed?v=${v}" style="width:320px;height:50px;border:0"></iframe><iframe id="ad" src="/again-not" style="position:absolute;top:300px;left:0;width:200px;height:60px;border:0"></iframe><input id="empty" style="position:absolute;top:400px;left:0"><header style="position:fixed;top:0;left:600px;z-index:2;width:200px;height:600px;background:#def">Shop</header><iframe id="behind" src="/again-not" style="position:absolute;top:100px;left:500px;width:200px;height:60px;border:0"></iframe>`);
      case "/again-not": return html(`<!doctype html><body style="background:#fd6">ad`);
      // What a person types in here is in the second one only.
      case "/over": return html(`<!doctype html><style>body{margin:0;font:20px Arial}input{display:block;width:380px;height:44px;margin:0 0 6px;box-sizing:border-box}</style><header id="top" style="position:sticky;top:0;height:60px;background:#def;padding:10px;box-sizing:border-box">Shop <a id="go" href="#">Cart</a></header>${`<input value="${v}">`.repeat(30)}<div style="position:fixed;left:40px;top:300px;width:300px;height:140px;background:#fff;border-radius:12px;border:1px solid"><button id="yes" style="margin:40px;padding:10px;font:inherit">Delete</button></div>`);
      // How a well known list to choose from is made. The clear field holds what the choice is called in code.
      case "/chooser": return html(`<!doctype html>${button}<p id="words">Some words</p><div id="chooser" style="position:absolute;top:300px;left:0;width:300px;height:56px;padding:16px;box-sizing:border-box"><span>Florida</span><input role="combobox" style="position:absolute;inset:16px;opacity:0;pointer-events:none" value="FL"></div><p id="part" style="position:absolute;top:500px">FL</p>`);
      // Filled in, and not to be seen. Many sites keep their sign-in form like this.
      case "/unseen": return html(`<!doctype html>${typed}${button}<form style="display:none"><input value="jane@site.test"></form><input type="hidden" value="tok"><div style="content-visibility:hidden"><input value="x"></div>`);
      case "/form": return html(`<!doctype html><style>input,textarea{display:block;margin:10px;width:300px;height:40px;box-sizing:border-box;border:4px solid #0a0;background:#fff}</style><div id="box" style="width:340px"><input id="full" value="Jane Doe"><input id="empty" placeholder="City"><input id="filled-in"><input type="checkbox" checked><input type="range"><button id="go">Go</button></div><nav id="next" style="position:absolute;left:500px;top:20px;width:200px;height:60px;background:#0a0">Jane Doe and others</nav><nav id="other" style="position:absolute;left:500px;top:100px;width:200px;height:60px;background:#0a0">Jane and others</nav>`);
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
  await page.locator("input, textarea").first().waitFor({ state: "attached" });
  // Its frame shares a process with the one of the test before, which can still be busy.
  if (path === "/hangs") await expect.poll(() => page.frames().some((f) => f.url().endsWith("/busy")), { timeout: 10_000 }).toBe(true);
  await wait(700);
  return page;
}

const ASK = `chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 990, height: 790 }, dpr: 1 }).then((r) => r.ok?.image ?? "")`;
const ASK_ALL = `chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 990, height: 790 }, dpr: 1 })`;
const read = (picture: string): PNG => PNG.sync.read(Buffer.from(picture.split(",")[1]!, "base64"));

interface Taken { png: PNG | null; fieldsLeftOut: boolean }
// The picture of one element, with six pixels around it unless there is only gray.
async function of(page: Page, selector: string): Promise<Taken> {
  const loupe = await scriptOf(page);
  await quota();
  const { ok } = (await loupe(`(() => { const { left, top, width, height } = "${selector}" === "window" ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : document.querySelector("${selector}").getBoundingClientRect(); return chrome.runtime.sendMessage({ type: "picture", rect: { left, top, width, height }, dpr: devicePixelRatio }); })()`)) as { ok: { image: string | null; fieldsLeftOut: boolean } };
  if (process.env["OUT"] && ok.image) writeFileSync(`${process.env["OUT"]}/ext-${new URL(page.url()).pathname.slice(1)}-${selector.replace("#", "")}.png`, Buffer.from(ok.image.split(",")[1]!, "base64"));
  return { png: ok.image ? read(ok.image) : null, fieldsLeftOut: ok.fieldsLeftOut };
}
// How much of a picture is loupe's gray.
const grays = ({ data }: PNG): number => {
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] === 138 && data[i + 1] === 143 && data[i + 2] === 152) n++;
  return n;
};
const seenOf = async (page: Page, selector: string, scale = 1): Promise<PNG> => {
  const { x, y, width, height } = await page.$eval(selector, (el) => el.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number });
  // Playwright's own picture of a page that is zoomed is not what the window shows.
  const all = scale === 1 ? PNG.sync.read(await page.screenshot({ animations: "allow" })) : await windowOf();
  const [left, top] = [Math.floor(x * scale), Math.floor(y * scale)];
  const seen = new PNG({ width: Math.ceil((x + width) * scale) - left, height: Math.ceil((y + height) * scale) - top });
  PNG.bitblt(all, seen, left, top, seen.width, seen.height, 0, 0);
  return seen;
};
// What Chrome gives loupe, with nothing hidden.
async function windowOf(): Promise<PNG> {
  await quota();
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return read(await worker.evaluate(() => (globalThis as unknown as { chrome: { tabs: { captureVisibleTab(o: object): Promise<string> } } }).chrome.tabs.captureVisibleTab({ format: "png" })));
}

// The same pixels, but for the outermost, which the element can share with what is next to it. The picture can
// have some room around the element, and at a scale like 2.2 that is one pixel more on some sides.
function isAsSeen(taken: PNG, seen: PNG, scale = 1): boolean {
  const rooms = taken.width > seen.width + 2 ? [Math.floor(6 * scale), Math.ceil(6 * scale)] : [0];
  const isAt = (left: number, top: number): boolean => {
    for (let y = 1; y < seen.height - 1; y++) for (let x = 1; x < seen.width - 1; x++) for (const c of [0, 1, 2]) if (taken.data[((y + top) * taken.width + x + left) * 4 + c] !== seen.data[(y * seen.width + x) * 4 + c]) return false;
    return true;
  };
  return rooms.some((left) => rooms.some((top) => isAt(left, top)));
}

// The rows of the page above that differ between two pictures, by more than `step` in any color.
function different(a: PNG, b: PNG, step = 0, looks = PAINTED): string[] {
  return Object.keys(looks).filter((_, i) => {
    const [left, top] = [(i % 3) * 330, Math.floor(i / 3) * ROW];
    for (let y = top; y < top + ROW; y++) {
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

describe("a copy of it that the page shows is not in the picture either", () => {
  it("wherever the page shows it, and however its field looks", async () => {
    const [seen, taken]: [PNG[], PNG[]] = [[], []];
    for (const which of [0, 1]) {
      const page = await visit(`/copied?which=${which}`);
      const now = async (): Promise<PNG> => PNG.sync.read(await page.screenshot());
      seen.push(await now());
      const loupe = await scriptOf(page);
      await quota();
      const reply = (await loupe(ASK_ALL)) as { ok: { image: string | null; fieldsLeftOut: boolean } };
      expect(reply.ok).toEqual({ image: expect.stringContaining("data:image/png"), fieldsLeftOut: true });
      taken.push(read(reply.ok.image!));
      await wait(700);
      expect(different(seen[which]!, await now(), 1, COPIED)).toEqual([]);
      await page.close();
    }
    expect(different(seen[0]!, seen[1]!, 0, COPIED)).toEqual(Object.keys(COPIED));
    expect(different(taken[0]!, taken[1]!, 0, COPIED)).toEqual([]);
  });

  it("and what is around it still is", async () => {
    const page = await visit("/search");
    await quota();
    const taken = read((await (await scriptOf(page))(ASK)) as string);
    const seen = PNG.sync.read(await page.screenshot());
    const inks = async (selector: string, png: PNG): Promise<number[]> => (await page.$$eval(selector, (els) => els.map((el) => el.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number }))).map((box) => {
      let n = 0;
      for (let y = Math.ceil(box.y); y < box.y + box.height; y++) for (let x = Math.ceil(box.x); x < box.x + box.width; x++) if (png.data[(y * png.width + x) * 4]! < 160) n++;
      return n;
    });
    // The words around it are there to the last pixel, and only the copies have gone.
    expect(await inks(".about", taken)).toEqual(await inks(".about", seen));
    expect((await inks("h2", taken)).every((n) => n > 100)).toBe(true);
    expect(await inks("em, b", taken)).toEqual([0, 0, 0]);
  });
});

// A header and a dialog with only filled fields behind them, at so many pixels for each of the page's.
async function overFields(scale: number): Promise<void> {
  const page = await visit("/over?v=4111 1111");
  await page.evaluate(() => scrollTo(0, 80));
  await wait(200);
  expect(await page.evaluate(() => devicePixelRatio)).toBeCloseTo(scale, 5);
  for (const selector of ["#go", "#yes", "#top"]) {
    const { png, fieldsLeftOut } = await of(page, selector);
    expect([selector, fieldsLeftOut, isAsSeen(png!, await seenOf(page, selector, scale), scale)]).toEqual([selector, false, true]);
  }
  const whole = (await of(page, "window")).png!;
  const isGray = (x: number, y: number): boolean => whole.data[(Math.round(y * scale) * whole.width + Math.round(x * scale)) * 4] === 138;
  const boxes = await page.$$eval("input", (els) => els.map((el) => el.getBoundingClientRect().toJSON() as { top: number; bottom: number }).filter((b) => b.top > 70 && b.bottom < 290));
  expect(boxes.length).toBeGreaterThan(2);
  for (const { top, bottom } of boxes) expect([isGray(1, top + 1), isGray(378, bottom - 1), isGray(390, top + 5)]).toEqual([true, true, false]);
}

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
  });

  it("the page looks as before by the time the check starts", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    expect(await loupe(`${ASK}.then((image) => [image.length > 100, getComputedStyle(document.querySelector("#card")).clipPath, document.getAnimations().length].join())`)).toBe("true,none,0");
  });

  // loupe's own time limit is not what this is about, and on a busy computer everything takes longer.
  const withTime = `
      const { setTimeout, Date: { now } } = globalThis;
      Date.now = () => now() + 9000;
      globalThis.setTimeout = (work, ms) => setTimeout(work, ms === 1000 ? 10_000 : ms);
      globalThis.asBefore = () => { Date.now = now; globalThis.setTimeout = setTimeout; delete globalThis.asBefore; };`;

  const giveTime = async (worker: Worker): Promise<void> => {
    onTestFinished(() => worker.evaluate("globalThis.asBefore?.()"));
    await worker.evaluate(`{ ${withTime} }`);
  };

  it("frames that keep reloading do not cost the picture, and are in it", async () => {
    const page = await visit("/reloads");
    const loupe = await scriptOf(page);
    await giveTime(context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker")));
    const frame = (await page.locator("iframe").first().boundingBox())!;
    for (let i = 0; i < 4; i++) {
      await quota();
      const taken = read((await loupe(ASK)) as string);
      expect([...taken.data.subarray((Math.round(frame.y + 100) * taken.width + Math.round(frame.x + 200)) * 4).subarray(0, 3)]).toEqual([255, 255, 255]);
    }
  });

  it.each(["/insists", "/boxless", "/on-top", "/only-a-copy"])("there is no picture when something typed could still be seen in it (%s)", async (path) => {
    const page = await visit(path);
    await quota();
    expect(await (await scriptOf(page))(ASK)).toBe("");
  });

  it.each(["/drawn-in-more", "/drawn-small", "/one-letter", "/framed-insists", "/framed-list"])("what shows it in a way that nobody can read is gray, and the rest is there (%s)", async (path) => {
    const taken: PNG[] = [];
    for (const v of ["4111 1111", "7020 3355"]) {
      const page = await visit(`${path}?v=${v}`);
      const whole = (await of(page, "window")).png!;
      taken.push(whole);
      expect(grays(whole)).toBeGreaterThan(300);
      const button = await of(page, "#go");
      expect([isAsSeen(button.png!, await seenOf(page, "#go")), button.fieldsLeftOut]).toEqual([true, false]);
      await page.close();
    }
    expect(taken[0]!.data.equals(taken[1]!.data)).toBe(true);
  });

  it("a button that touches a filled field keeps its edge", async () => {
    const page = await visit("/attached");
    const { png, fieldsLeftOut } = await of(page, "#go");
    const seen = await seenOf(page, "#go");
    expect([isAsSeen(png!, seen), fieldsLeftOut]).toEqual([true, false]);
    // Gray only around it would look like a border of its own, so the picture ends where it does.
    expect([png!.width - seen.width, png!.height - seen.height, grays(png!)]).toEqual([0, 0, 0]);
  });

  it("a filled field is gray only where it is", async () => {
    const page = await visit("/chooser");
    const [words, chooser, part] = [await of(page, "#words"), await of(page, "#chooser"), await of(page, "#part")];
    // The last one is a text of two letters far away. Those are in nearly every word, so they are not looked for.
    expect([words, chooser, part].map(({ png, fieldsLeftOut }) => [grays(png!) > 0, fieldsLeftOut])).toEqual([[false, false], [true, true], [false, false]]);
  });

  it("every frame that can be seen is gray when one of them has something typed in it, and none when nothing has", async () => {
    const page = await visit("/payment?v=4111 1111");
    const { png, fieldsLeftOut } = await of(page, "window");
    const at = (x: number, y: number): number[] => [...png!.data.subarray((y * png!.width + x) * 4).subarray(0, 3)];
    const [gray, yellow, blue] = [[138, 143, 152], [255, 221, 102], [221, 238, 255]];
    const number = (await page.locator("#number").boundingBox())!;
    expect([at(Math.round(number.x + 5), Math.round(number.y + 5)), at(100, 340), at(550, 130), at(650, 130)]).toEqual([gray, gray, gray, blue]);
    expect(fieldsLeftOut).toBe(true);
    const heading = await of(page, "#go");
    expect([heading.fieldsLeftOut, grays(heading.png!)]).toEqual([false, 0]);
    // Nothing but a gray box is no picture.
    expect((await of(page, "#number")).png).toBeNull();
    await page.close();
    const empty = await visit("/payment?v=");
    const other = await of(empty, "window");
    expect([other.fieldsLeftOut, grays(other.png!)]).toEqual([false, 0]);
    expect([...other.png!.data.subarray((340 * other.png!.width + 100) * 4).subarray(0, 3)]).toEqual(yellow);
  });

  it("what lies over a filled field is as it is on the page", () => overFields(1));

  it("there is no picture while the developer tools pretend another screen, because nobody knows where things are in it", async () => {
    const page = await visit("/plain");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 2, mobile: false });
    await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(2);
    expect((await of(page, "#go")).png).toBeNull();
  });

  it("there is no picture while the page is zoomed in with two fingers, because it would be of another part", async () => {
    const page = await visit("/plain");
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(2);
    expect((await of(page, "#go")).png).toBeNull();
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(1);
    expect((await of(page, "#go")).png).not.toBeNull();
  });

  it("there is no picture when a field moves while it is taken", async () => {
    const page = await visit("/over?v=4111 1111");
    await page.evaluate(() => void setInterval(() => scrollTo(0, 80 + (Date.now() % 40)), 10));
    expect((await of(page, "window")).png).toBeNull();
  });

  it("a wrapper without a box costs the picture only of what is in it", async () => {
    const page = await visit("/islands");
    const loupe = await scriptOf(page);
    await quota();
    const { x, y, width, height } = (await page.locator("#go").boundingBox())!;
    expect(await loupe(`chrome.runtime.sendMessage({ type: "picture", rect: { left: ${x}, top: ${y}, width: ${width}, height: ${height} }, dpr: 1 }).then((r) => r.ok.image !== null)`)).toBe(true);
    // With the code itself in it, there is a picture without the code.
    await quota();
    const png = read((await loupe(ASK)) as string);
    let ink = 0;
    for (let at = (300 * png.width) * 4; at < 340 * png.width * 4; at += 4) if (png.data[at]! < 130) ink++;
    expect(ink).toBe(0);
  });

  it("filled fields that nobody sees do not cost the picture", async () => {
    const page = await visit("/unseen");
    await quota();
    expect(((await (await scriptOf(page))(ASK)) as string).length).toBeGreaterThan(100);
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
  });

  // What can happen to the window at the very moment Chrome takes its picture. It runs in loupe's own background.
  it.each([
    ["its tab is dragged out of the window", `await chrome.windows.create({ tabId: mine }); await wait(150); return take(...a);`],
    ["its tab was dragged out just before", null],
    ["another tab comes to the front", `await chrome.tabs.update(other, { active: true }); await wait(150); return take(...a);`],
    ["another tab comes to the front for a moment", `await chrome.tabs.update(other, { active: true }); await wait(150); const image = await take(...a); await chrome.tabs.update(mine, { active: true }); await wait(200); return image;`],
  ])("there is no picture when %s", async (_name, script) => {
    const other = await visit("/private");
    const page = await visit("/plain");
    await page.bringToFront();
    const loupe = await scriptOf(page);
    await quota();
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await giveTime(worker);
    await worker.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const all = await chrome.tabs.query({});
      const mine = all.find((t) => t.url.endsWith("/plain")).id, other = all.find((t) => t.url.endsWith("/private")).id;
      const take = chrome.tabs.captureVisibleTab;
      globalThis.taken = 0;
      chrome.tabs.captureVisibleTab = async (...a) => { taken++; chrome.tabs.captureVisibleTab = take; ${script ?? "return take(...a);"} };
      ${script ? "" : `const { executeScript } = chrome.scripting;
      chrome.scripting.executeScript = async (...a) => { chrome.scripting.executeScript = executeScript; const found = await executeScript(...a); await chrome.windows.create({ tabId: mine }); await wait(150); return found; };`}
    })()`);
    expect(await loupe(ASK)).toBe("");
    expect(await worker.evaluate("asBefore(), taken")).toBe(script ? 1 : 0);
    expect(await page.$eval("#card", (el) => getComputedStyle(el).clipPath)).toBe("none");
    // The next one is a picture of the right tab again.
    await page.bringToFront();
    await fitWindow(page);
    await quota();
    const next = read((await loupe(ASK)) as string);
    expect([...next.data.subarray(next.data.length - 4)]).toEqual([255, 255, 255, 255]);
  });

  it("there is no picture when the page itself gives no answer", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    // What Chrome says when the page goes away under the script.
    await worker.evaluate(`{ const { executeScript } = chrome.scripting; let left = 2; chrome.scripting.executeScript = async (...a) => { const found = await executeScript(...a); if (!--left) chrome.scripting.executeScript = executeScript; return found.map((f) => (f.frameId === 0 ? { ...f, result: null } : f)); }; }`);
    expect(await loupe(ASK)).toBe("");
  });

  // Counts the pictures Chrome is asked for, in loupe's own background. `slow` makes it take that long
  // to say which tab is on screen, which loupe asks just before.
  async function countShots(slow = 0): Promise<() => Promise<number>> {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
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
  });

  it("no picture is taken late when Chrome itself is slow", async () => {
    const page = await visit("/plain");
    const loupe = await scriptOf(page);
    await quota();
    const shots = await countShots(1300);
    expect(await loupe(ASK)).toBe("");
    await wait(1800);
    expect(await shots()).toBe(0);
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
    // Until long after the frame has woken up.
    const looks = new Set<string>();
    for (const until = Date.now() + 6500; Date.now() < until; await wait(60)) looks.add(await page.$eval("#card", (el) => getComputedStyle(el).clipPath));
    expect(looks).toEqual(new Set(["none"]));
    expect(await shots()).toBe(0);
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

  it("empty fields, checkboxes and sliders as they are, and a gray box for a filled field, with a word about it", async () => {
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
    const reply = (await loupe(`chrome.runtime.sendMessage({ type: "picture", rect: { left: 0, top: 0, width: 1000, height: 800 }, dpr: 1 })`)) as { ok: { image: string; fieldsLeftOut: boolean } };
    expect(reply.ok.fieldsLeftOut).toBe(true);
    const png = read(reply.ok.image);
    const seen = PNG.sync.read(await page.screenshot());
    const boxes = await page.$$eval("#full, #empty, #filled-in", (els) => els.map((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; }));
    expect(boxes.map((box) => colors(seen, box) > 1000)).toEqual([true, true, true]);
    expect(boxes.map((box) => colors(png, box) > 1000)).toEqual([false, true, false]);
    // A copy of it goes too, and a text that only shares a word with it stays.
    const texts = [{ x: 510, y: 60, width: 100, height: 15 }, { x: 510, y: 140, width: 100, height: 15 }];
    expect(texts.map((box) => colors(seen, box) > 1000)).toEqual([true, true]);
    expect(texts.map((box) => colors(png, box) > 1000)).toEqual([false, true]);
    // Everything below the fields and the little room around them is the same, to the last pixel.
    const below = (Math.ceil(boxes[2]!.y + boxes[2]!.height) + 4) * png.width * 4;
    expect(png.data.subarray(below, 700 * png.width * 4).equals(seen.data.subarray(below, 700 * png.width * 4))).toBe(true);
    // Not a word about a filled field that is not in the picture.
    await quota();
    const button = (await page.locator("#go").boundingBox())!;
    const small = (await loupe(`chrome.runtime.sendMessage({ type: "picture", rect: { left: ${button.x}, top: ${button.y}, width: ${button.width}, height: ${button.height} }, dpr: 1 })`)) as { ok: { image: string; fieldsLeftOut: boolean } };
    expect([small.ok.image.length > 100, small.ok.fieldsLeftOut]).toEqual([true, false]);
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
  });
});

// One browser at a time, so this one comes last and the other is closed first.
describe("on a screen with two pixels for each of the page's", () => {
  beforeAll(async () => {
    await context.close();
    context = await openBrowser(1, 2);
  });
  it("what lies over a filled field is as it is on the page, and the gray is where the fields are", () => overFields(2));
  it("also when the browser is zoomed, and a field starts at a part of a pixel", async () => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const zoom = (by: number) => worker.evaluate((by) => (globalThis as unknown as { chrome: { tabs: { setZoom(by: number): Promise<void> } } }).chrome.tabs.setZoom(by), by);
    await (await visit("/plain")).bringToFront();
    await zoom(1.1);
    onTestFinished(() => zoom(1));
    await overFields(2.2);
  });
});
