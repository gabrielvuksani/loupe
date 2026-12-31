import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { probeFocus } from "../src/focus-probe";
import { loadChecks, STEADY_LETTERS } from "../src/browser";
import { page as html } from "./helpers/serve";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ args: [STEADY_LETTERS] });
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
  const { probes, notChecked } = await probeFocus(page, await loadChecks(page));
  expect(probes.filter((p) => !p.changed).map((p) => p.selector)).toEqual(["#bad", "#badlink", "#last"]);
  expect(probes).toHaveLength(15);
  expect(notChecked).toEqual([]);
  await page.close();
});

it("stops after a set number of controls and says so", async () => {
  const page = await browser.newPage();
  await page.setContent(html(Array.from({ length: 30 }, (_, i) => `<button id="b${i}">${i}</button>`).join("")));
  const { probes, notChecked } = await probeFocus(page, await loadChecks(page));
  expect(probes).toHaveLength(20);
  expect(notChecked).toEqual(["Keyboard focus after the first 20 controls."]);
  await page.close();
});

const probe = async (body: string, script = "0") => {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.setContent(html(body, CSS));
  await page.evaluate(script);
  const { probes, notChecked } = await probeFocus(page, await loadChecks(page));
  await page.close();
  return { order: probes.map((p) => p.selector), unchanged: probes.filter((p) => !p.changed).map((p) => p.selector), notChecked };
};

it("starts at the top, also when the page has put focus further down, and when that is before a frame", async () => {
  const found = await probe(`<button id="bad">Nothing</button><button id="t" tabindex="2">First</button><input id="mid" aria-label="Email"><button id="last">Last</button>`, `document.querySelector("#mid").focus()`);
  expect(found).toEqual({ order: ["#t", "#bad", "#mid", "#last"], unchanged: ["#t", "#bad", "#last"], notChecked: [] });
  const framed = await probe(`<button id="bad">Nothing</button><input id="mid" aria-label="Email"><iframe title="ad" srcdoc="<button>1</button><button>2</button>"></iframe>`, `document.querySelector("#mid").focus()`);
  expect(framed).toEqual({ order: ["#bad", "#mid"], unchanged: ["#bad"], notChecked: [] });
});

it("starts at the top of an open dialog", async () => {
  const found = await probe(`<button id="behind">x</button><dialog id="d"><button id="a">a</button><button id="b">b</button></dialog>`, `document.querySelector("#d").showModal()`);
  expect(found).toEqual({ order: ["#a", "#b"], unchanged: ["#a", "#b"], notChecked: [] });
});

it("says what it did not reach when a field keeps the Tab key for itself", async () => {
  const found = await probe(`<button id="a">a</button><textarea id="code" aria-label="Code"></textarea><button id="b">b</button><button id="c">c</button>`, `document.querySelector("#code").addEventListener("keydown", (e) => e.key === "Tab" && e.preventDefault())`);
  expect(found).toEqual({ order: ["#a", "#code"], unchanged: ["#a"], notChecked: ["Keyboard focus on 2 controls that the Tab key did not reach."] });
});

// A date has a stop for the day, the month and the year, and a player one for each of its buttons.
it("goes on after a control that the Tab key stops at several times", async () => {
  const found = await probe(`<input type="date" id="f1" aria-label="From"><input type="datetime-local" id="f2" aria-label="To"><audio id="f3" controls></audio><button id="c">c</button><a href="/x" id="l">l</a><style>input[type]:focus-within,audio:focus{outline:3px solid #2563eb}</style>`);
  expect(found.order).toEqual(["#f1", "#f2", "#f3", "#c", "#l"]);
  expect(found.unchanged).toEqual(expect.arrayContaining(["#c", "#l"]));
  expect(found.notChecked).toEqual([]);
});

it("compares a text field like any other control when it shows no cursor", async () => {
  const found = await probe(
    `<input id="clear" aria-label="a" style="caret-color:transparent"><input id="faint" aria-label="b" style="color:transparent"><input id="fixed" aria-label="c" readonly>
     <div id="note" contenteditable="true" style="caret-color:rgba(0,0,0,0)">x</div><input id="ring" aria-label="d" class="ring" style="caret-color:transparent"><input id="normal" aria-label="e"><style>.ring:focus-visible{outline:3px solid #2563eb}</style>`,
  );
  expect(found.unchanged).toEqual(["#clear", "#faint", "#fixed", "#note"]);
});

// Presses the real key on the same page as it is when nobody has touched it.
async function untouched(body: string): Promise<string[]> {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.setContent(html(body, CSS));
  const order: string[] = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const id = await page.evaluate(() => (document.activeElement === document.body ? "" : `#${document.activeElement!.id}`));
    if (!id || order.includes(id)) break;
    order.push(id);
  }
  await page.close();
  return order;
}

const LONG = `<button id="a">a</button><button id="t" tabindex="2">t</button><button id="o" tabindex="1">o</button><h2 id="part" style="margin-top:1500px">Part</h2><input id="mid" aria-label="Email"><button id="last">z</button>`;
it.each([
  ["nothing", "0"],
  ["a jump to a part of it", `location.hash = "part"`],
  ["focus further down", `document.querySelector("#mid").focus()`],
  ["focus that was set and taken away", `document.querySelector("#mid").focus(); document.activeElement.blur()`],
  ["focus on something that went away", `const x = document.createElement("button"); document.body.append(x); x.focus(); x.remove()`],
  ["focus on the first", `document.querySelector("#o").focus()`],
])("starts where a person starts, after %s", async (_name, script) => {
  const order = await untouched(LONG);
  expect(order).toEqual(["#o", "#t", "#a", "#mid", "#last"]);
  expect(await probe(LONG, script)).toEqual({ order, unchanged: ["#o", "#t", "#a", "#last"], notChecked: [] });
});

it("leaves nothing of its own behind, also in a dialog, and does not count it", async () => {
  const page = await browser.newPage();
  await page.setContent(html(`<button id="x">x</button><dialog id="d"><button id="a">a</button><button id="m">m</button></dialog>`));
  await page.evaluate(`document.querySelector("#d").showModal(); document.querySelector("#m").focus()`);
  const before = await page.evaluate(() => document.documentElement.outerHTML);
  const { probes } = await probeFocus(page, await loadChecks(page));
  expect(probes.map((p) => p.selector)).toEqual(["#a", "#m"]);
  expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(before);
  await page.close();
});

const KEEPS_TAB = `document.querySelector("#code").addEventListener("keydown", (e) => e.key === "Tab" && e.preventDefault())`;
it.each([
  ["the page put focus on one after it", `<button id="a">a</button><textarea id="code" aria-label="Code"></textarea><input id="mail" aria-label="Email"><button id="last">z</button>`, `${KEEPS_TAB}; document.querySelector("#mail").focus()`],
  ["one of them cannot be given focus by a script", `<button id="a">a</button><textarea id="code" aria-label="Code"></textarea><button id="mid">m</button><details id="bare"><p>x</p></details>`, `${KEEPS_TAB}; document.querySelector("#mid").focus()`],
])("counts only the controls it tested when a field keeps the Tab key and %s", async (_name, body, script) => {
  expect(await probe(body, script)).toEqual({ order: ["#a", "#code"], unchanged: ["#a"], notChecked: ["Keyboard focus on 2 controls that the Tab key did not reach."] });
});

// A card whose link shows focus with a ring around the card, however far the link is from its edges.
const words = "<p>Some words about it that take two lines in a card of this width, as they mostly do.</p>";
const link = `<h3><a class="t" href="/x">Read the story</a></h3>`;
const box = (style: string, inner: string): string => `<div class="card" style="${style}">${inner}</div>`;
it.each([
  ["with its title at the left", box("padding:24px", link + words)],
  ["with a lot of space", box("padding:48px", link + words)],
  ["with a picture beside the text", box("padding:24px;width:520px", `<div style="display:flex;gap:16px"><div style="flex:none;width:140px;height:160px;background:#cbd5e1"></div><div>${link}${words}</div></div>`)],
  ["in the middle of the text", box("padding:32px;text-align:center", words + link + words)],
  ["with a price", box("padding:40px;text-align:center", `<p style="font-size:40px">12.00</p>${link}${words}`)],
])("sees the ring around a card %s, and no ring where there is none", async (_name, card) => {
  const css = (ring: string): string => `<style>.card{position:relative;width:360px;box-sizing:border-box;margin:80px;border:1px solid #ddd}.t{display:inline;padding:0;margin:0;background:none}${ring}</style>`;
  expect((await probe(card + css(".card:focus-within{box-shadow:0 0 0 2px #4f46e5}"))).unchanged).toEqual([]);
  expect((await probe(card + css(""))).unchanged).toHaveLength(1);
});

// A page that changes its clock just before a picture is taken, whichever ones `at` says.
async function probeWithClock(body: string, at: (picture: number) => string, change = (el: Element, text: string): void => void (el.textContent = text)) {
  const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
  await page.setContent(html(body, CSS));
  const beside = await loadChecks(page);
  const take = page.screenshot.bind(page);
  let taken = 0;
  page.screenshot = async (options) => {
    await page.$eval("#clock", change, at(taken++));
    return take(options);
  };
  const { probes, notChecked } = await probeFocus(page, beside);
  await page.close();
  return { order: probes.map((p) => p.selector), unchanged: probes.filter((p) => !p.changed).map((p) => p.selector), notChecked };
}
const clock = (away: string): string => `<p id="clock" style="font-size:30px;height:36px;margin:${away} 0 0">12:00</p>`;
const MOVES = "Keyboard focus on 1 control, because the page changes by itself.";

// The first picture is with focus, then come two without, and then one with focus again.
it.each([
  ["once, beside the control", "0111", "0"],
  ["for a moment, beside the control", "0100", "0"],
  ["for a while, far from the control", "011000", "300px"],
  ["for a while and once more, far from the control", "011011", "300px"],
])("does not take a change of the page for visible focus: %s", async (_name, shown, away) => {
  const found = await probeWithClock(`<button id="a" style="margin:0">a</button>${clock(away)}`, (n) => (shown[n] === "1" ? "12:00" : ""));
  expect(found).toEqual({ order: [], unchanged: [], notChecked: [MOVES] });
});

it("does not call a ring missing when the page takes focus back", async () => {
  const dialog = `<button id="a" class="ring">a</button><button id="b" class="ring">b</button><style>.ring:focus{outline:5px solid #2563eb}</style>`;
  // The way many dialogs keep focus inside, at once or a moment later.
  for (const back of ["e.target.focus()", "setTimeout(() => e.target.focus())"]) {
    const { unchanged, notChecked } = await probe(dialog, `document.addEventListener("focusout", (e) => { if (!e.relatedTarget) ${back}; })`);
    expect(unchanged).toEqual([]);
    expect(notChecked[0]).toBe("Keyboard focus on 2 controls, because the page moves focus by itself.");
  }
});

it("does not call a ring missing when the page moves focus before the first picture", async () => {
  // The first picture is taken just after focus has gone on to the next control.
  const { order, notChecked } = await probeWithClock(`<button id="a" class="ring">a</button><p id="clock"></p><button id="b" class="ring">b</button><style>.ring:focus{outline:5px solid #2563eb}</style>`, (n) => String(n), (_el, n) => void (n === "0" && document.getElementById("b")!.focus()));
  expect(order).not.toContain("#a");
  expect(notChecked[0]).toBe("Keyboard focus on 1 control, because the page moves focus by itself.");
});

it("does not call a ring missing when it is still there for a moment after focus has left", async () => {
  // The page takes the ring off by itself, a little later. The second picture still shows it.
  const { order, unchanged, notChecked } = await probeWithClock(`<button id="a" style="outline:5px solid #2563eb">a</button><p id="clock"></p>`, (n) => String(n), (_el, n) => void (document.getElementById("a")!.style.outlineColor = Number(n) < 2 ? "#2563eb" : "transparent"));
  expect({ order, unchanged, notChecked }).toEqual({ order: [], unchanged: [], notChecked: [MOVES] });
});

// Each of these gives its button a ring by a script, and takes it off some time after focus has gone.
const RING = `const on = (el) => (el.style.outline = "5px solid #2563eb"), off = (el) => (el.style.outline = "");`;
const [NONE, OTHERS] = [`<button id="none">None</button>`, `<input id="mail" aria-label="Email"><button id="other">Other</button>`];
it.each([
  // At the end, or a slow computer takes a picture of another one just as the ring goes.
  ["600 ms later", `${RING} a.onfocus = () => on(a); a.onblur = () => setTimeout(off, 600, a)`, `${NONE}${OTHERS}<button id="a">a</button>`],
  ["once something else has focus", `${RING} a.onfocus = () => on(a); document.addEventListener("focusin", (e) => e.target !== a && off(a))`, `<button id="a">a</button>${NONE}${OTHERS}`],
  ["only when focus goes on to something else", `${RING} a.onfocus = () => on(a); a.onblur = (e) => e.relatedTarget && off(a)`, `<button id="a">a</button>${NONE}${OTHERS}`],
])("does not call a ring missing that the page takes away %s, and still finds the one that is", async (_name, script, among) => {
  expect(await probe(`<button id="a">a</button>`, script)).toEqual({ order: [], unchanged: [], notChecked: [MOVES] });
  expect(await probe(among, script)).toEqual({ order: ["#none", "#mail", "#other"], unchanged: ["#none", "#other"], notChecked: [MOVES] });
});

it("nor one further down, where the page had to scroll first", async () => {
  const far = `<button id="top">Top</button><h2 style="margin-top:1500px">Part</h2><button id="a">a</button><button id="ring">Ring</button><button id="none">None</button><style>#ring:focus-visible{outline:3px solid #2563eb}</style>`;
  const script = `${RING} a.onfocus = () => on(a); document.addEventListener("focusin", (e) => e.target !== a && off(a))`;
  expect(await probe(far, script)).toEqual({ order: ["#top", "#ring", "#none"], unchanged: ["#top", "#none"], notChecked: [MOVES] });
  // Also when it is a part of the page that scrolls.
  const pane = `<button id="top">Top</button><div style="height:500px;overflow:auto"><h2 style="margin-top:900px">Part</h2><button id="a">a</button><button id="ring">Ring</button><button id="none">None</button></div><style>#ring:focus-visible{outline:3px solid #2563eb}</style>`;
  expect(await probe(pane, script)).toEqual({ order: ["#top", "#ring", "#none"], unchanged: ["#top", "#none"], notChecked: [MOVES] });
});

// All of these go by one rule: once nothing has focus, does the place look as it did with focus?
const LATE = `${RING} a.onfocus = () => on(a); a.onblur = () => setTimeout(off, 600, a)`;
const far = (inner: string): string => `<h2 style="margin-top:1500px">Part</h2>${inner}`;
const top = `<button id="top">Top</button>`;
it.each([
  ["a text field", `${top}${far(`<button id="a">a</button><input id="mail" aria-label="Email">`)}`, ["#top", "#mail"], ["#top"]],
  ["another scroll", `${top}${far(`<button id="a">a</button>`)}${far(`<button id="b">b</button>`)}`, ["#top", "#b"], ["#top", "#b"]],
  ["nothing", `${top}${far(`<button id="a">a</button>`)}`, ["#top"], ["#top"]],
  ["another scroll, in a part of the page that scrolls", `${top}<div style="height:500px;overflow:auto">${far(`<button id="a">a</button>`)}${far(`<button id="b">b</button>`)}</div>`, ["#top", "#b"], ["#top", "#b"]],
])("does not call a ring missing that goes a moment later, when the page had to scroll and %s comes after it", async (_name, body, order, unchanged) => {
  expect(await probe(body, LATE)).toEqual({ order, unchanged, notChecked: [MOVES] });
});

it("finds a missing ring after a field that says what is wrong with it", async () => {
  const form = `<form><label for="m">Email</label><input id="m" required><p id="say"></p><button type="button" id="go">Sign up</button></form>`;
  expect(await probe(form, `m.onblur = () => { if (!m.value) say.textContent = "Please fill this in"; }`)).toEqual({ order: ["#m", "#go"], unchanged: ["#go"], notChecked: [] });
});

it("finds each missing ring again where it was, in a page and in parts of it that are scrolled by now", async () => {
  const list = (id: string): string => `<div style="height:200px;overflow:auto">${[1, 2, 3].map((n) => `<button id="${id}${n}" style="margin:150px 10px">${id}${n}</button>`).join("")}</div>`;
  const all = ["a1", "a2", "a3", "b1", "b2", "b3", "end"].map((id) => `#${id}`);
  expect(await probe(`${list("a")}${far(list("b"))}${far(`<button id="end">end</button>`)}`)).toEqual({ order: all, unchanged: all, notChecked: [] });
});

it("finds them also in a list that only keeps the rows on screen", async () => {
  const list = `<div id="list" style="height:300px;overflow:auto"><div id="rows" style="height:720px;position:relative"></div></div>`;
  const draw = `const draw = () => {
    const first = Math.floor(list.scrollTop / 60), on = (i) => i >= first - 1 && i <= first + 7;
    for (const row of [...rows.children]) if (!on(+row.id.slice(1)) && row !== document.activeElement) row.remove();
    for (let i = 0; i < 12; i++) if (on(i) && !document.getElementById("r" + i)) {
      const row = Object.assign(document.createElement("button"), { id: "r" + i, textContent: "Row " + i });
      row.style.cssText = "position:absolute;margin:0;height:40px;top:" + i * 60 + "px";
      rows.insertBefore(row, [...rows.children].find((other) => +other.id.slice(1) > i) ?? null);
    }
  }; draw(); list.onscroll = draw`;
  const all = Array.from({ length: 12 }, (_, i) => `#r${i}`);
  expect(await probe(list, draw)).toEqual({ order: all, unchanged: all, notChecked: [] });
});

it("says that it could not check a control that is somewhere else by the end, also when its place looks the same", async () => {
  const body = `<p id="say"></p><button id="a">a</button><button id="b">b</button><button id="c">c</button>`;
  expect(await probe(body, `b.onblur = () => (say.style.height = "300px")`)).toEqual({ order: ["#c"], unchanged: ["#c"], notChecked: ["Keyboard focus on 2 controls, because the page changes by itself."] });
  const same = `<button id="a">Same</button><input id="mail" aria-label="Email">`;
  expect(await probe(same, `mail.onblur = () => { const other = a.cloneNode(true); other.id = "other"; other.tabIndex = -1; a.before(other); a.style.marginTop = "200px"; }`)).toEqual({ order: ["#mail"], unchanged: [], notChecked: [MOVES] });
});

// What is gone or not displayed is in the corner of the window for a script, and this one was in that corner.
it.each([
  ["is gone", "e.target.remove()"],
  ["is hidden", "e.target.hidden = true"],
  ["is not displayed", `e.target.style.display = "none"`],
  ["cannot be seen", `e.target.style.visibility = "hidden"`],
  ["is smaller", `e.target.style.width = "8px"`],
])("says that it could not check a control that %s by the end, also when nothing of it was to be seen", async (_name, then) => {
  const found = await probe(
    `<button id="gone" aria-label="Skip" style="position:fixed;left:0;top:0;width:40px;height:40px;margin:0;padding:0;background:none"></button><button id="bad">Nothing</button><button id="outline">Outline</button><style>[hidden]{display:none!important}</style>`,
    `document.querySelector("#gone").addEventListener("blur", (e) => setTimeout(() => { ${then}; }, 50))`,
  );
  expect(found.unchanged).toEqual(["#bad"]);
  expect(found.notChecked).toHaveLength(1);
});

it("checks a real check box without a size behind a drawn one", async () => {
  const box = (id: string): string => `<label style="display:block;margin:60px"><input type="checkbox" id="${id}" style="position:absolute;width:0;height:0;margin:0;opacity:0"><i style="display:inline-block;width:20px;height:20px;border:1px solid"></i> Terms</label>`;
  expect(await probe(`${box("none")}${box("ring")}<style>#ring:focus-visible + i{outline:3px solid #2563eb}</style>`)).toEqual({ order: ["#none", "#ring"], unchanged: ["#none"], notChecked: [] });
});

it("does not call a ring missing when the page puts focus back before the last look", async () => {
  // The first two pictures are with focus and without. The ring is still there, and in the third it is there again.
  const found = await probeWithClock(`<button id="a" style="outline:5px solid #2563eb">a</button><p id="clock"></p>`, (n) => String(n), (_el, n) => void (n === "2" && document.getElementById("a")!.focus()));
  expect(found).toEqual({ order: [], unchanged: [], notChecked: [MOVES] });
});

it("says so when loupe itself cannot give a control focus again", async () => {
  // A script cannot reach into a closed web component, and the page does nothing here.
  const root = `<button style="margin:9px">x</button><style>button:focus{outline:5px solid #2563eb}</style>`;
  const { unchanged, notChecked } = await probe(`<x-a id="a"></x-a><x-a id="b"></x-a>`, `for (const el of document.querySelectorAll("x-a")) el.attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(root)}`);
  expect(unchanged).toEqual([]);
  expect(notChecked[0]).toBe("Keyboard focus on 2 controls, because loupe could not give them focus again.");
});

it("passes over a page inside the page, and says nothing about its focus", async () => {
  const found = await probe(`<button id="a">a</button><object id="o" data="about:blank" type="text/html"></object><button id="b">b</button>`);
  expect(found).toEqual({ order: ["#a", "#b"], unchanged: ["#a", "#b"], notChecked: [] });
});

it("does not take a page that moves by itself for visible focus, and says that it could not check", async () => {
  const always = (n: number): string => "x".repeat((n % 30) + 1);
  const buttons = `<button id="ring" class="ring">Ring</button><button id="none">None</button><style>.ring:focus-visible{outline:3px solid #2563eb}</style>`;
  expect(await probeWithClock(buttons + clock("300px"), always)).toEqual({ order: ["#ring"], unchanged: [], notChecked: [MOVES] });
  // Also when it is right next to it.
  expect(await probeWithClock(`${clock("0")}<button id="none" style="margin:0">None</button>`, always)).toEqual({ order: [], unchanged: [], notChecked: [MOVES] });
});
