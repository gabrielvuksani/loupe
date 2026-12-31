import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { elementPrompt, isFailure, pagePrompt, selectionText, type Audit, type ElementPacket } from "@loupe/engine";
import type { InPage } from "@loupe/engine/in-page";
import { inPageScript } from "../src/in-page-script";
import { page as html } from "./helpers/serve";

// The one check that the panel, the popover and the daemon all run, on the pages that used to fool it.
declare const __loupe: InPage;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
});
afterAll(() => browser?.close());

// The same checks, with an axe of which something is broken. By default it fails when it is run.
function brokenAxeScript(broken = `run: () => Promise.reject(new Error("axe broke"))`): string {
  const contents = `import axe from "axe-core"; import { createInPage } from "@loupe/engine/in-page";
    globalThis.__loupe = createInPage({ setup: axe.setup, teardown: axe.teardown, commons: axe.commons, run: axe.run, ${broken} });`;
  const resolveDir = fileURLToPath(new URL("../../extension", import.meta.url));
  return buildSync({ stdin: { contents, resolveDir, loader: "ts" }, bundle: true, format: "iife", write: false }).outputFiles[0]!.text;
}

async function load(body: string, css = ""): Promise<void> {
  await page.setContent(html(body, css));
  await page.evaluate(inPageScript());
}
async function audit(body: string, css = ""): Promise<Audit> {
  await load(body, css);
  return page.evaluate(() => __loupe.audit());
}
const inspect = (selector: string): Promise<ElementPacket> =>
  page.evaluate((s) => __loupe.inspect(document.querySelector(s)!), selector);
const rules = (a: Audit, category = "a11y"): string[] => a.findings.filter((f) => f.category === category).map((f) => f.ruleId);
const failures = (a: Audit) => a.findings.filter((f) => f.category === "a11y");

// Apply every fix loupe offers, then check again.
async function fixAll(before: Audit): Promise<Audit> {
  const changes = failures(before).flatMap((f) => (f.fix?.changes ?? []).map((c) => ({ selector: f.selector, property: c.property, to: c.to })));
  return page.evaluate(async (c) => {
    const applied = __loupe.apply(c);
    if (applied.some((a) => a.result !== "applied")) throw new Error(JSON.stringify(applied));
    return __loupe.audit();
  }, changes);
}

describe("contrast", () => {
  it("leaves readable text on see-through dark cards alone", async () => {
    const a = await audit(`<div class="card"><p>Readable text on a dark card</p></div>`, `body{background:#14171f;color:#f3f5f8} .card{background:rgba(255,255,255,.08);padding:20px}`);
    expect(failures(a)).toEqual([]);
    expect(a.score).toBe(100);
  });

  it("does not read a zero blue channel as see-through: white on black passes", async () => {
    expect(failures(await audit(`<button style="background:rgb(0,0,0);color:#fff;border:0;padding:16px 24px;font-size:16px">Save</button>`))).toEqual([]);
  });

  it("finds pale oklch text, and its fix works", async () => {
    const a = await audit(`<p style="color:oklch(0.85 0.01 250)">Pale text on white</p>`);
    expect(rules(a)).toEqual(["contrast"]);
    expect(failures(await fixAll(a))).toEqual([]);
  });

  it.each(["rgb(34,197,94)", "rgb(249,115,22)", "rgb(14,165,233)", "#aaaaaa", "#94a3b8"])("offers a fix that works for white text on %s", async (bg) => {
    const a = await audit(`<button style="background:${bg};color:#fff;border:0;padding:16px 24px;font-size:16px">Buy now</button>`);
    expect(rules(a)).toEqual(["contrast"]);
    expect(failures(await fixAll(a))).toEqual([]);
  });

  it("offers no fix when see-through layers mean a new color would not settle it", async () => {
    const a = await audit(`<p style="color:#777;opacity:.5">Faded text on white</p>`);
    expect(rules(a)).toEqual(["contrast"]);
    expect(a.findings[0]!.fix).toBeUndefined();
  });

  it("says a gradient was not checked, and does not call it a failure", async () => {
    const a = await audit(`<p style="background:linear-gradient(#111,#333) #fff;color:#fff;padding:20px">Text on a gradient</p>`);
    expect(failures(a)).toEqual([]);
    expect(a.notChecked.join()).toMatch(/contrast/i);
  });

  it("does not claim a picture is behind text that is only scrolled out of view, or count empty fields", async () => {
    const app = `body{margin:0;height:100vh;background:#fff} main{height:100vh;overflow:auto}`;
    const a = await audit("<p>Some text</p>".repeat(80), app);
    expect(a.notChecked).toEqual([expect.stringMatching(/^Contrast of \d+ pieces of text\..*scrolled out of view/)]);
    expect((await audit(`<label>Note <textarea></textarea></label>`)).notChecked).toEqual([]);
  });

  it("skips disabled controls and controls with no text", async () => {
    expect(rules(await audit(`<button disabled style="color:#ccc;background:#fff;padding:16px">Off</button> <label>Agree <input type="checkbox"></label>`))).toEqual([]);
  });

  it("offers no color when the text is painted with a fill of its own, even in the same color", async () => {
    const a = await audit(`<p id="own" style="color:#bbb;-webkit-text-fill-color:#bbb">Own fill</p><p id="plain" style="color:#bbb">Plain</p>`);
    expect(failures(a).map((f) => [f.selector, f.fix !== undefined])).toEqual([["#own", false], ["#plain", true]]);
    expect(await page.$eval("#plain", (el) => [getComputedStyle(el).color, el.getAttribute("style"), document.getAnimations().length])).toEqual(["rgb(187, 187, 187)", "color:#bbb", 0]);
  });

  it("looks past loupe's own color blindness preview", async () => {
    await load(`<p style="color:#bbb">Pale</p>`);
    const fix = await page.evaluate(async () => {
      document.documentElement.style.filter = "url(#loupe-color-vision)";
      return (await __loupe.audit()).findings[0]!.fix;
    });
    await page.evaluate(() => (document.documentElement.style.filter = ""));
    expect(fix).toBeTruthy();
  });

  it("counts a low-contrast element once", async () => {
    const a = await audit(`<p style="color:#bbb">Pale</p>`);
    expect(a.findings).toHaveLength(1);
    expect(a.score).toBe(88);
  });
});

describe("targets", () => {
  it("leaves a labelled checkbox at the browser's own size alone", async () => {
    const a = await audit(`<label><input type="checkbox"> One</label><label><input type="checkbox"> Two</label><button>Go</button><button>x</button>`);
    expect(a.findings).toEqual([]);
  });

  const icon = `<button><svg width="10" height="10"></svg></button>`;
  const select = "<select><option>1<option>2</select>";
  it("leaves selects and icon buttons at the browser's own size alone, also in a flex row or as wide as the page", async () => {
    const a = await audit(`${select}<br>${select}<br>${select}<br>${icon}<br>${icon}<br>${icon}<div style="display:flex">${icon}${icon}</div><select style="width:100%"><option>1</select>`);
    expect(a.findings.filter((f) => f.ruleId === "target-size")).toEqual([]);
  });

  it("does not count the box-sizing reset that nearly every site has as a change of size", async () => {
    const a = await audit(`${`<input aria-label="Name" style="display:block;margin:0">`.repeat(3)}${select}<br>${icon}`, "*,*::before,*::after{box-sizing:border-box}");
    expect(a.findings.filter((f) => f.ruleId === "target-size")).toEqual([]);
  });

  describe.each(["tailwind-4", "bootstrap-5", "normalize-8"])("with the reset of %s", (name) => {
    const reset = readFileSync(new URL(`./fixtures/resets/${name}.css`, import.meta.url), "utf8");
    // Rows of a filter list, as close together as the text allows.
    const rows = (control: string): string => Array(4).fill(`<div class="row">${control}</div>`).join("");
    const css = `${reset} body{font:14px/20px Georgia} .row{min-height:20px}`;
    const targets = async (control: string, more = ""): Promise<string[]> =>
      (await audit(rows(control), css + more)).findings.filter((f) => f.ruleId === "target-size").map((f) => f.category);

    it.each(["checkbox", "radio", "range", "color"])("leaves an untouched %s alone", async (type) => {
      expect(await targets(`<input type="${type}" aria-label="Yes">`)).toEqual([]);
    });

    it.each([
      ["a checkbox drawn by the page", "checkbox", "appearance:none;width:13px;height:13px;border:1px solid #000"],
      ["a checkbox made smaller", "checkbox", "width:10px;height:10px"],
      ["a checkbox made a little larger", "checkbox", "width:1.1em;height:1.1em"],
      ["a radio button that is scaled", "radio", "transform:scale(.8)"],
      ["a thin slider", "range", "height:6px"],
      ["a color field made into a dot", "color", "width:16px;height:16px;padding:0;border:0"],
    ])("still fails %s", async (_name, type, style) => {
      expect(await targets(`<input type="${type}" aria-label="Yes" class="own">`, `.own{${style}}`)).toContain("a11y");
    });
  });

  it("leaves an untouched summary alone, and not one the page made smaller", async () => {
    const list = "<details><summary>Shipping</summary><p>Text</p></details>".repeat(3);
    expect((await audit(list)).findings).toEqual([]);
    expect(rules(await audit(list, "summary{font-size:11px}"))).toEqual(Array(3).fill("target-size"));
  });

  it.each([
    ["buttons made 21px high", "display:block;height:21px;width:60px;padding:0;border:0;background:#111;color:#fff;font-size:12px;margin:0", "<button>Go</button>"],
    ["buttons made 20px high", "display:block;height:20px;width:60px;padding:0;border:0;background:#111;color:#fff;font-size:12px;margin:0", "<button>Go</button>"],
    ["checkboxes drawn by the page at the usual 13px", "appearance:none;width:13px;height:13px;border:1px solid #000;margin:0", `<input type="checkbox" aria-label="Yes">`],
    ["shrunken selects", "height:16px;font-size:9px;margin:0;display:block", `<select aria-label="Pick"><option>1</select>`],
  ])("does not leave out %s", async (_name, style, control) => {
    const a = await audit(control.repeat(3).replace(/<(button|input|select)/g, `<$1 class="c"`), `main{line-height:0;font-size:0} .c{${style}}`);
    expect(rules(a)).toContain("target-size");
  });

  it("draws nothing to look at controls that are large enough", async () => {
    await load("<button style='width:100px;height:50px'>Go</button>".repeat(20));
    const drawn = await page.evaluate(async () => {
      let n = 0;
      const watch = new MutationObserver((m) => (n += m.length));
      watch.observe(document.documentElement, { childList: true, subtree: true });
      await __loupe.audit();
      await new Promise((r) => setTimeout(r));
      return n;
    });
    expect(drawn).toBe(0);
  });

  it("runs none of the page's code and loads nothing when it draws a copy", async () => {
    await load(`<button><x-badge>1</x-badge></button>`);
    const made = await page.evaluate(async () => {
      let n = 0;
      customElements.define("x-badge", class extends HTMLElement { connectedCallback() { n++; } });
      await __loupe.audit();
      return n;
    });
    expect(made).toBe(1);
  });

  it.each(["transform:scale(.75)", "zoom:.5"])("fails controls the page shrinks with %s, but offers no size for them", async (shrink) => {
    const a = await audit(`<div class="s"><button>a</button><button>b</button><button>c</button></div>`, `.s{${shrink}} button{width:22px;height:22px;padding:0;border:0;margin:0;background:#000;color:#fff}`);
    const targets = failures(a).filter((f) => f.ruleId === "target-size");
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.every((f) => f.fix === undefined)).toBe(true);
  });

  it("leaves a visually hidden skip link alone", async () => {
    const a = await audit(`<a href="#m" class="sr">Skip to content</a><p id="m">Text</p>`, `.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`);
    expect(a.findings).toEqual([]);
  });

  it("fails crowded tiny controls, and the fix covers both sides", async () => {
    const a = await audit(`<button>a</button><button>b</button><button>c</button>`, `button{width:16px;height:18px;padding:0;border:0;margin:0;background:#000;color:#fff;font-size:12px}`);
    expect(new Set(rules(a))).toEqual(new Set(["target-size"]));
    expect(failures(a).length).toBeGreaterThan(1);
    expect(a.findings[0]!.fix!.changes.map((c) => c.property)).toEqual(["min-width", "min-height"]);
    expect(rules(await fixAll(a))).toEqual([]);
  });

  it("only notes a 32px button", async () => {
    const a = await audit(`<button style="height:32px;width:90px">Save</button>`);
    expect(a.score).toBe(100);
    expect(rules(a, "note")).toEqual(["target-size"]);
  });

  it("leaves links inside a sentence alone", async () => {
    expect((await audit(`<p>Read the <a href="/terms">terms of use</a> and the <a href="/privacy">privacy policy</a> first.</p>`)).findings).toEqual([]);
  });
});

describe("names and roles come from axe", () => {
  it.each([
    [`<input type="checkbox" id="t"><label for="t">Agree to terms</label>`, "checkbox", "Agree to terms"],
    [`<img id="t" src="data:," alt="Company logo">`, "img", "Company logo"],
    [`<span id="a">Read more</span><span id="b">about pricing</span><a id="t" href="/p" aria-labelledby="a b">Read more</a>`, "link", "Read more about pricing"],
    [`<div id="t" role="button" tabindex="0">Save draft</div>`, "button", "Save draft"],
    [`<input id="t" type="search" aria-label="Search">`, "searchbox", "Search"],
  ])("%s", async (body, role, name) => {
    await load(body);
    expect((await inspect("#t")).a11y).toEqual({ role, name });
  });

  it("says nothing when an element has no role", async () => {
    await load(`<div id="t">Plain</div>`);
    expect((await inspect("#t")).a11y).toBeUndefined();
  });
});

describe("typed values stay on the page", () => {
  it("are left out of the text, the HTML and the attributes, for a field and for anything around it", async () => {
    await load(
      `<form id="f"><label for="card">Card number</label><input id="card" value="4111-secret"><input type="hidden" name="csrf" value="tok-secret">
       <textarea id="note" aria-label="Note">draft-secret</textarea><div id="rich" contenteditable="true" role="textbox" aria-label="Bio"><p id="inner">bio-secret</p></div>
       <label id="wrap">Remind me in <input id="days" value="days-secret"> days</label>
       <input type="submit" value="Pay now"></form>`,
    );
    for (const s of ["#f", "#card", "#note", "#rich", "#inner", "#wrap", "#days"]) {
      const packet = await inspect(s);
      expect(JSON.stringify(packet), s).not.toContain("secret");
    }
    expect((await inspect("#f")).outerHTML).toContain("Card number");
    expect((await inspect("[type=submit]")).attrs!["value"]).toBe("Pay now");
  });

  it("are left out of the name, whoever gives it", async () => {
    await load(
      `<h2 id="title" contenteditable="true">secret title</h2><div id="own" contenteditable="true" role="button">secret  own\n text</div>
       <a id="by" href="/x" aria-labelledby="lbl gone">Go</a><span id="lbl">Account <input id="acc"></span>
       <a id="by2" href="/y" aria-labelledby="title">Go</a><a id="by3" href="/z" aria-labelledby="part">Go</a><div contenteditable="true"><b id="part">secret part</b></div>
       <label id="one">Seat <input id="seat" value="a"> and aisle</label><button id="deep">Pay <x-field></x-field></button>
       <label>Turn on <input id="on" type="checkbox"></label><input id="hint" placeholder="Your name">`,
    );
    const names = await page.evaluate(async () => {
      document.querySelector("x-field")!.attachShadow({ mode: "open" }).innerHTML = `<input value="secret-deep">`;
      (document.querySelector("#acc") as HTMLInputElement).value = "secret-typed";
      (document.querySelector("#hint") as HTMLInputElement).value = "secret-me";
      const out: Record<string, string | undefined> = {};
      for (const id of ["title", "own", "by", "by2", "by3", "seat", "deep", "on", "hint"]) out[id] = (await __loupe.inspect(document.getElementById(id)!)).a11y?.name;
      return out;
    });
    expect(names).toEqual({ title: "", own: "", by: "Account", by2: "Go", by3: "Go", seat: "Seat and aisle", deep: "Pay", on: "Turn on", hint: "Your name" });
  });

  // Pages keep a copy of what is typed next to the field, to size it or to paint it in colors.
  const PIN = "my PIN is 4471";
  it.each([
    ["an attribute around it", `<div class="grow" data-replicated-value="${PIN}"><textarea aria-label="Message">${PIN}</textarea></div>`, "div"],
    ["a hidden element beside it", `<div><textarea aria-label="Message">${PIN}</textarea><div style="visibility:hidden">${PIN}&nbsp;</div></div>`, "div"],
    ["the hidden element itself", `<textarea aria-label="Message">${PIN}</textarea><div id="t" style="visibility:hidden">${PIN}</div>`, "#t"],
    ["words in colors", `<div><textarea aria-label="Code">${PIN}</textarea><pre><b>my</b> <i>PIN</i> is <u>44</u><u>71</u></pre></div>`, "div"],
    ["other line breaks", `<div><textarea aria-label="Message">my PIN\nis 4471</textarea><p>my PIN<br>is 4471</p></div>`, "div"],
    ["a sentence far away, in capitals", `<input aria-label="Message" value="${PIN}"><section><div id="t" title="You wrote: ${PIN}!">You wrote &ldquo;MY PIN IS 4471&rdquo;.</div></section>`, "#t"],
    ["an address", `<input aria-label="Search" value="${PIN}"><a id="t" href="/find?q=my+PIN+is+4471&amp;page=2">Next</a>`, "#t"],
    ["an address, spelled another way", `<input aria-label="Search" value="${PIN} caf\u00e9"><a id="t" href="/find?q=my%20PIN%20is%204471%20caf%C3%A9">Next</a>`, "#t"],
    ["data", `<textarea aria-label="Message">my PIN\nis 4471</textarea><div id="t" data-state='{"draft":"my PIN\\nis 4471"}'>x</div>`, "#t"],
    ["the name of a button", `<input aria-label="Tag" value="${PIN}"><button id="t" aria-label="Add ${PIN}">+</button>`, "#t"],
    ["a card number in groups", `<input aria-label="Card" value="4471447144714471"><div id="t">4471 4471 4471 4471</div>`, "#t"],
    ["data, with quotes", `<textarea aria-label="Draft">new "sample" 4471</textarea><div id="t" data-state='{"draft":"new \\"sample\\" 4471"}'>x</div>`, "#t"],
    ["data, with a backslash and letters written as numbers", `<textarea aria-label="Path">C:\\caf\u00e9\\4471</textarea><div id="t" data-state='{"path":"C:\\\\caf\\u00e9\\\\4471"}'>x</div>`, "#t"],
    ["an address made by a form", `<input aria-label="Search" value="rock'n'roll + 4471"><a id="t" href="/find?q=rock%27n%27roll+%2B+4471&amp;page=2">Next</a>`, "#t"],
    ["an address in which a plus is a plus", `<input aria-label="Tag" value="C++ 4471"><a id="t" href="/tags/C++%204471/new">New</a>`, "#t"],
    ["an address inside an address", `<input aria-label="Search" value="rock'n'roll 4471"><a id="t" href="/login?next=%2Ffind%3Fq%3Drock%2527n%2527roll%2B4471">Sign in</a>`, "#t"],
    ["data inside an address", `<textarea aria-label="Draft">new "sample" 4471</textarea><a id="t" href="/edit?state=%7B%22draft%22%3A%22new%20%5C%22sample%5C%22%204471%22%7D">Edit</a>`, "#t"],
    ["an address with a percent sign of its own", `<input aria-label="Search" value="${PIN}"><a id="t" href="/find?off=100%&amp;q=my+PIN+is+4471&amp;to=%E9%">Next</a>`, "#t"],
    ["data that is cut off", `<input aria-label="Search" value="${PIN}"><div id="t" data-state='{"a":"\\u12","draft":"my PIN is\\n4471","b":"\\'>x</div>`, "#t"],
    ["a sentence without spaces between its words", `<input aria-label="Name" value="\u5c71\u7530\u592a\u90ce4471"><p id="t">\u5165\u529b\uff1a\u5c71\u7530\u592a\u90ce4471\u3067\u3059</p>`, "#t"],
    ["the attribute of a web component", `<x-field id="t" value="${PIN}"></x-field><script>document.querySelector("x-field").attachShadow({ mode: "open" }).innerHTML = '<input value="${PIN}">'</script>`, "#t"],
  ])("are left out where the page has a copy in %s", async (_name, body, selector) => {
    await load(body);
    const packet = await inspect(`main > ${selector}, main > section > ${selector}`);
    expect(JSON.stringify(packet)).not.toMatch(/4471|44<|71</);
  });

  it("leaves the rest of an address and of data alone", async () => {
    await load(`<input aria-label="Search" value="rock'n'roll"><a id="t" href="/find?q=rock%27n%27roll&amp;page=2" data-state='{"q":"rock\\u0027n\\u0027roll","page":2}'>Next</a>`);
    const { attrs, outerHTML } = await inspect("#t");
    expect(attrs!["href"]).toBe("/find?q=&page=2");
    expect(outerHTML).toContain("{&quot;q&quot;:&quot;&quot;,&quot;page&quot;:2}");
  });

  it("counts every character that is not a space, and looks for nothing shorter than three", async () => {
    await load(`<input aria-label="a" value="C++"><input aria-label="b" value="a b"><input aria-label="c" value="p@$$!!"><p id="t">Option C: learn C and C++ or ab and a b today. Not p@$$!! but p$!.</p><a id="sum" href="/x?sum=1+2">1+2</a>`);
    expect((await inspect("#t")).text).toBe("Option C: learn C and or ab and a b today. Not but p$!.");
  });

  // One of these used to stop loupe on the whole page. A list item has a value of its own, which is a number.
  it("can be in any element, and what else that calls its value stops nothing", async () => {
    await load(
      `<ul><li id="li" contenteditable="true">Buy milk</li></ul><progress contenteditable value="0.5">Buy milk</progress><x-odd contenteditable>Buy milk</x-odd>
       <svg><input id="in-svg"/><textarea>x</textarea></svg><form id="f"><input name="attributes" value="x"><input name="children"></form><p id="copy">Buy milk today</p><a id="by" href="/x" aria-labelledby="li">Go</a><button id="add">Add</button>`,
    );
    await page.evaluate(() => void Object.defineProperty(document.querySelector("x-odd")!, "value", { value: { a: 1 } }));
    const a = await page.evaluate(() => __loupe.audit());
    expect(a.score).not.toBeNull();
    for (const s of ["#add", "#li", "#copy", "#by", "#f", "main"]) expect(JSON.stringify(await inspect(s)), s).not.toMatch(/milk/);
    expect((await inspect("#add")).text).toBe("Add");
  });

  it("are not what the page says cannot be edited, however it writes that", async () => {
    await load(`<div id="t">${["false", "FALSE", "no"].map((v) => `<p contenteditable="${v}">Fixed ${v}</p>`).join("")}<p contenteditable="TRUE">secret</p></div>`);
    expect((await inspect("#t")).text).toBe("Fixed false Fixed FALSE Fixed no");
  });

  it("are left out of the name of a chosen file", async () => {
    await load(`<div id="t"><input type="file" aria-label="Resume"><span>Jane Doe.pdf</span></div>`);
    await page.setInputFiles("[type=file]", { name: "Jane Doe.pdf", mimeType: "text/plain", buffer: Buffer.from("x") });
    expect(JSON.stringify(await inspect("#t"))).not.toMatch(/Jane/);
  });

  it("take nothing else along: not a part of a word, not one or two letters, and not what the site calls its elements", async () => {
    await load(
      `<input aria-label="a" value="art"><input aria-label="b" value="on"><input aria-label="c" value="save">
       <form id="t" class="save"><p>Start on the art of saving</p><button id="save" type="button" name="save" data-testid="save">Save now</button></form>`,
    );
    const { text, outerHTML } = await inspect("#t");
    expect(text).toBe("Start on the of saving now");
    expect(outerHTML).toContain(`<button id="save" type="button" name="save" data-testid="save">`);
    expect(await page.evaluate(() => __loupe.find(__loupe.describe(document.querySelector("#save")!).selector)?.id)).toBe("save");
    expect((await inspect("#save")).attrs).toMatchObject({ id: "save", name: "save", "data-testid": "save" });
  });

  it("cost a scan none of the page's own words", async () => {
    const words = (typed: string) => `<input id="search" aria-label="Search" value="${typed}"><nav><a id="pricing" href="/pricing" style="display:block;height:50px">Pricing</a><a href="/more" style="display:block;height:50px">Learn more</a></nav><button id="plan" style="height:50px" aria-expanded="pricing menu">Pricing</button><p style="color:#bbb">pricing</p>`;
    const said = async (typed: string): Promise<string[]> => (await audit(words(typed))).findings.map((f) => `${f.selector} ${f.label} ${f.message}`);
    const plain = await said("");
    expect(plain.join()).toMatch(/"Learn more" does not say/);
    // The name of the attribute, and never what is in it: that can hold what somebody typed.
    expect(plain).toContain("#plan button#plan Invalid ARIA attribute value: aria-expanded.");
    for (const typed of ["pricing", "Pricing", "learn more", "menu"]) expect(await said(typed), typed).toEqual(plain);
  });

  it("leave no words run together where they were, and none of them comes back with a space", async () => {
    await load(`<div id="t"><p>Dear</p><div contenteditable="true"><p>sample one</p><p>sample two</p></div><p>Total<b>sample one</b></p><p>sample</p><p>two</p><p>Bye</p></div>`);
    expect((await inspect("#t")).text).toBe("Dear Total Bye");
  });

  // Every way axe has to quote an attribute, on the field itself, in an editor, and far away.
  it.each([
    ["a value that is not allowed", `<input id="pin" aria-label="PIN" aria-expanded="draft ${PIN}"><div id="ed" contenteditable="true" role="textbox" aria-label="Notes" aria-live="saved ${PIN}"><b aria-busy="${PIN}!">${PIN}</b></div><section><button aria-expanded="${PIN}">Far</button><button aria-expanded="so: ${PIN}">Too</button></section>`, /^[^"`]*: aria-(expanded|live|busy)\.$/, 7],
    ["a value with quotes in it", `<input id="pin" aria-label="PIN"><button aria-expanded='"${PIN}", "x"' aria-haspopup="y ${PIN}">x</button>`, /^Invalid ARIA attribute values: aria-expanded,? aria-haspopup\.$|^Invalid ARIA attribute values: aria-haspopup,? aria-expanded\.$/, 1],
    ["a language", `<input id="pin" aria-label="PIN"><p lang="${PIN}">x</p>`, /lang/, 1],
    ["the id of a message", `<input id="pin" aria-label="PIN" aria-invalid="true" aria-errormessage="PIN4471"><p id="PIN4471">Wrong</p>`, /^aria-errormessage value must use/, 1],
  ])("are left out of a scan that finds %s", async (_name, body, message, count) => {
    await load(body);
    await page.fill("#pin", body.includes("PIN4471") ? "PIN4471" : PIN);
    const a = await page.evaluate(() => __loupe.audit());
    const quoting = a.findings.filter((f) => f.ruleId.startsWith("axe:"));
    expect(quoting.map((f) => f.message)).toEqual(Array(count).fill(expect.stringMatching(message)));
    expect(JSON.stringify(quoting.map((f) => f.message))).not.toMatch(/4471/);
  });
});

describe("the text of an element", () => {
  // An agent looks for these words in the source, and a person reads them. A tag does not say how it is shown.
  it.each([
    ["blocks and a button", `<h2>Order 12</h2><p>34 items</p><button>Cancel</button>`, "Order 12 34 items Cancel"],
    ["a new line", `Ships<br>Tomorrow`, "Ships Tomorrow"],
    ["pieces of one line", `Dis<span>count</span> of <b>1</b>0<i>%</i>`, "Discount of 10%"],
    ["blocks that a style puts on one line", `<div style="display:inline">Dis</div><div style="display:inline">count</div>`, "Discount"],
    ["the items of a row", `<div style="display:flex"><span>Red</span><span>Blue</span></div>`, "Red Blue"],
    ["the items of a row in a wrapper without a box", `<div style="display:flex">Or<x-a style="display:contents"><span>Red</span><span>Blue</span></x-a></div>`, "Or Red Blue"],
    ["the items of a grid", `<div style="display:grid"><b>Total</b><b>12</b></div>`, "Total 12"],
    ["the cells of a table", `<table><tr><td>Desk</td><td>12</td></tr><tr><td>Lamp</td><td>3</td></tr></table>`, "Desk 12 Lamp 3"],
    ["a badge with room around it", `Inbox<span style="display:inline-block;padding:0 6px">3</span>`, "Inbox 3"],
    ["buttons next to each other", `<button>Save</button><button>Cancel</button>`, "Save Cancel"],
    ["a word whose letters move one by one", [..."Hello"].map((c) => `<span style="display:inline-block">${c}</span>`).join(""), "Hello"],
    ["what lies over a corner", `Cart<span style="position:absolute;top:0">2</span>`, "Cart 2"],
    ["room before a piece of a line", `Order 12<span style="margin-left:24px">34 items</span>`, "Order 12 34 items"],
    ["room after a piece of a line, and none before it", `Dis<b style="margin-right:4px">count</b>10<i>%</i>`, "Discount 10%"],
    ["a number with room before it", `Inbox<span style="margin-left:8px">3</span>`, "Inbox 3"],
    ["room before a badge, and none after it", `Inbox<span style="display:inline-block;margin-left:6px">3</span>/9`, "Inbox 3/9"],
    ["room in a line that reads from the right", `<p dir="rtl">\u05d0\u05d1<span style="margin-right:24px">\u05d2\u05d3</span>\u05d4</p>`, "\u05d0\u05d1 \u05d2\u05d3\u05d4"],
    ["a sign that is moved a little", `10<small style="margin-left:2px">%</small>`, "10%"],
    ["a highlighted part of a word", `Dis<mark style="padding:0 4px;border:1px solid">cou</mark>nt`, "Discount"],
    ["a highlighted part whose padding is taken back", `Dis<mark style="display:inline-block;padding:0 4px;margin:0 -4px">cou</mark>nt`, "Discount"],
    ["an empty piece that is not shown", `Dis<span style="display:none"></span>count`, "Discount"],
    ["an empty piece without a letter size", `Dis<span style="font-size:0"></span>count`, "Discount"],
    ["a piece in one without a letter size", `Dis<span style="font-size:0"><span style="font-size:16px">cou</span></span>nt`, "Discount"],
    ["words that are not shown", `Save<span hidden>Saving</span><i>d</i>`, "Saved"],
  ])("has a space where the page shows another line or box, and only there: %s", async (_name, body, text) => {
    await load(`<section id="t">${body}</section>`);
    expect((await inspect("#t")).text).toBe(text);
  });
});

describe("everything that leaves the page goes through one door", () => {
  const MARK = "Demo4471";
  const TYPED = `<input id="typed" aria-label="Name" value="${MARK}">`;
  // At an address of its own, which the page can also keep a copy in.
  async function visit(body: string, path = "/"): Promise<void> {
    await page.route("http://demo.test/**", (route) => route.fulfill({ contentType: "text/html", body: html(body) }));
    await page.goto(`http://demo.test${path}`);
    await page.unroute("http://demo.test/**");
    await page.evaluate(inPageScript());
  }

  // All but class and type, which are always the site's.
  const NAMES = `id name for role title alt placeholder value href src action formaction cite poster data srcset srcdoc style lang dir part slot is itemprop content label summary list form headers target rel
    aria-label aria-labelledby aria-describedby aria-description aria-controls aria-owns aria-expanded aria-live aria-valuetext aria-errormessage aria-roledescription
    data-testid data-test data-cy data-id data-state data-source data-inspector-relative-path onclick x-thing`.split(/\s+/);
  const all = (extra = ""): string => NAMES.map((name) => `${name}="${["href", "src", "action"].includes(name) ? `/${MARK}/list?q=${MARK}&page=2#${MARK}` : `a ${MARK} b`}"`).join(" ") + extra;

  it("a copy in every attribute, the text, a message, a name and the address is nowhere in what comes out", async () => {
    await visit(
      `${TYPED}<section ${all()}>
         <button ${all(` data-t style="color:#bbb"`).replace(/style="a[^"]*"/, "")}>Send ${MARK} now<i ${all()}>${MARK}</i></button><a ${all()}>${MARK}</a><img ${all()}></section>
       <div id="${MARK}" role="${MARK}" tabindex="3" style="color:#bbb">pale</div><div role="bad ${MARK}">x</div>`,
      `/find/${MARK}?q=${MARK}&page=2#/${MARK}`,
    );
    const found = await page.evaluate(() => __loupe.audit());
    expect(found.findings.filter(isFailure).length).toBeGreaterThan(3);
    const outs = [JSON.stringify(found), pagePrompt(found.findings, "", { url: found.address, notChecked: found.notChecked })];
    for (const selector of ["[data-t]", "section", "a", "img", `[role="${MARK}"]`, "main", "body", "html"]) {
      const packet = await inspect(selector);
      outs.push(JSON.stringify(packet), elementPrompt(packet), selectionText(packet, null));
    }
    for (const out of outs) expect(out.match(/.{0,80}demo4471.{0,40}/i)?.[0]).toBeUndefined();
    expect(found.address).toBe("http://demo.test/find/?q=&page=2#/");
    // What is left is still of use.
    const { outerHTML, text } = await inspect("[data-t]");
    expect(text).toBe("Send now");
    expect(outerHTML).toContain(`href="//list?q=&amp;page=2#"`);
  });

  it("an element with a copy in its id keeps a selector that reaches it, and only it", async () => {
    const box = (id: string): string => `<div id="${id}"><input type="checkbox" id="include-${id}" name="members[${id}]"><b style="color:#bbb">Pale</b></div>`;
    await visit(`${TYPED}<form id="${MARK}-form">${box(MARK)}${box(`x-${MARK}`)}${box("other")}</form><x-card></x-card>`);
    const seen = await page.evaluate((mark) => {
      document.querySelector("x-card")!.attachShadow({ mode: "open" }).innerHTML = `<p id="${mark}">x</p><p id="in-${mark}">y</p>`;
      const every = [...document.querySelectorAll("*"), ...document.querySelector("x-card")!.shadowRoot!.querySelectorAll("*")];
      const selectors = every.map((el) => __loupe.describe(el).selector);
      return { wrong: every.filter((el, i) => __loupe.find(selectors[i]!) !== el).length, twice: selectors.length - new Set(selectors).size, said: every.map((el) => JSON.stringify(__loupe.describe(el))).join() };
    }, MARK);
    expect([seen.wrong, seen.twice]).toEqual([0, 0]);
    expect(seen.said).not.toMatch(/4471/);
    // The site's other names are as they were.
    expect(seen.said).toContain("#include-other");
    // What an agent sends back changes the same three, and then they pass.
    const { findings } = await page.evaluate(() => __loupe.audit());
    const pale = findings.filter((f) => f.ruleId === "contrast");
    expect(pale).toHaveLength(3);
    const applied = await page.evaluate((c) => __loupe.apply(c).map((a) => a.result), pale.map((f) => ({ selector: f.selector, property: "color", to: "#111" })));
    expect(applied).toEqual(["applied", "applied", "applied"]);
    expect((await page.evaluate(() => __loupe.audit())).findings.filter((f) => f.ruleId === "contrast")).toEqual([]);
  });

  it("loupe's own values stay whole when somebody typed one of them", async () => {
    const body = (values: string[]): string => `${values.map((v) => `<input aria-label="x" style="height:50px" value="${v}">`).join("")}<p id="t" style="color:rgb(180,180,255);font-weight:500;font-size:16px;width:255px">Pale words</p>${`<button style="width:16px;height:18px;padding:0;border:0;background:#111">a</button>`.repeat(3)}`;
    const values = ["255", "500", "1.9", "180", "16px", "4.5", "rgb"];
    await visit(body(values.map(() => "")));
    const [plain, plainPacket] = [await page.evaluate(() => __loupe.audit()), await inspect("#t")];
    await visit(body(values));
    const [found, packet] = [await page.evaluate(() => __loupe.audit()), await inspect("#t")];
    expect(found).toEqual(plain);
    expect({ styles: packet.styles, findings: packet.findings, box: packet.box }).toEqual({ styles: plainPacket.styles, findings: plainPacket.findings, box: plainPacket.box });
    expect(failures(found).length).toBeGreaterThan(3);
    expect(failures(await fixAll(found))).toEqual([]);
  });

  it("the names a site gives its elements, and the path of an address, lose a code and keep a word", async () => {
    await visit(`<input aria-label="a" value="pricing"><input aria-label="b" value="jane@site.test"><input aria-label="c" value="hero">
      <a id="t" name="pricing" aria-describedby="pricing" data-testid="pricing" data-source="src/hero.tsx:42" title="pricing" href="/pricing/jane@site.test/x?q=pricing&amp;page=2#pricing">Next</a><p id="pricing">About pricing</p><a id="u" data-source="jane@site.test/x.tsx:4" href="#pricing">Down</a>`, "/pricing?tab=pricing");
    const { attrs, source, outerHTML } = await inspect("#t");
    expect(attrs).toEqual({ id: "t", "data-testid": "pricing", name: "pricing", href: "/pricing//x?q=&page=2#" });
    expect(source).toEqual({ file: "src/hero.tsx", line: 42 });
    expect(outerHTML).toContain(`aria-describedby="pricing"`);
    expect(outerHTML).toContain(`title=""`);
    // Half a path would lead to another file.
    expect((await inspect("#u")).source).toBeUndefined();
    expect((await page.evaluate(() => __loupe.audit())).address).toBe("http://demo.test/pricing?tab=");
  });

  it("the address of the page keeps the site it is on, whatever was typed", async () => {
    await visit(`<input aria-label="Share" value="http://demo.test/doc/12?key=abc"><input aria-label="Site" value="demo.test">`, "/doc/12?key=abc");
    expect((await page.evaluate(() => __loupe.audit())).address).toMatch(/^http:\/\/demo\.test(\/|$)/);
  });

  it("a role that does not exist is said without it", async () => {
    await visit(`${TYPED}<div role="${MARK}">a</div><div role="bad ${MARK}">b</div><div role="widget">c</div>`);
    const said = (await page.evaluate(() => __loupe.audit())).findings.filter((f) => f.ruleId === "axe:aria-roles").map((f) => f.message);
    expect(said).toEqual(["Role must be one of the valid ARIA roles.", "Roles must be one of the valid ARIA roles.", "Abstract role cannot be directly used."]);
  });

  it("what nobody sees in the HTML goes as a whole", async () => {
    await visit(`${TYPED}<div id="t"><!-- ${MARK} --><template><b>${MARK}</b><template>${MARK}</template></template><script type="text/x">${MARK}</script>Row</div>`);
    expect((await inspect("#t")).outerHTML).toBe(`<div id="t">Row</div>`);
  });

  // The names come from axe, which joins the words of neighbors, and reads what is only in an attribute.
  it.each([
    ["words that touch each other", `<button id="t">Send<i>${MARK}</i></button>`, "Send"],
    ["a picture in it", `<a id="t" href="/x">Photo<img alt="${MARK}" src="data:,"></a>`, "Photo"],
    ["a drawing that names itself", `<a id="t" href="/x"><svg role="img" aria-label="Photo of ${MARK}"></svg></a>`, "Photo of"],
    ["another element", `<span id="of">Order<b>${MARK}</b></span><button id="t" aria-labelledby="of">x</button>`, "Order"],
  ])("a name made of %s has no copy in it", async (_name, body, name) => {
    await visit(TYPED + body);
    expect((await inspect("#t")).a11y!.name).toBe(name);
  });

  // A copy that touches the next word is no whole word in what axe makes of it.
  it.each([
    ["the label of a picture before a word", (v: string) => `<button id="t"><span role="img" aria-label="${v}">JD</span>Account</button>`, "JDAccount"],
    ["the label of a drawing after a word", (v: string) => `<a id="t" href="/x">Photo<svg role="img" aria-label="${v}"></svg></a>`, "Photo"],
    ["a title inside", (v: string) => `<a id="t" href="/x">Photo<span title="${v}"></span></a>`, "Photo"],
    ["a label that names a field", (v: string) => `<label for="t">Email<span role="img" aria-label="${v}"></span></label><input id="t">`, "Email"],
    ["an element that names another", (v: string) => `<span id="of">Hi<svg role="img" aria-label="${v}"></svg></span><button id="t" aria-labelledby="of">x</button>`, "Hi"],
    ["an element inside that is named by one elsewhere", (v: string) => `<b id="who">${v}</b><button id="t">Remove<span role="img" aria-labelledby="who">x</span></button>`, "Removex"],
    ["a list to choose from in a label", (v: string) => `<label>Send to<select><option>${v}</option></select><input type="checkbox" id="t"></label>`, null],
  ])("a name has no copy joined to another word in it: %s", async (_name, body, name) => {
    for (const typed of [MARK, "Jane Doe", "pat@example.test"]) {
      await visit(`<input aria-label="Name" value="${typed}">${body(typed)}`);
      const { a11y } = await inspect("#t");
      expect(a11y!.name.replace(/\s/g, "").toLowerCase(), typed).not.toContain(typed.replace(/\s/g, "").toLowerCase());
      if (name) expect(a11y!.name).toBe(name);
    }
  });

  it("a name keeps a word that only has the same letters in it", async () => {
    await visit(`<input aria-label="Tag" value="art"><button id="t">Start</button><button id="u">Start<i>art</i></button><button id="v">Start <i>art</i> now</button><button id="w">Start <svg role="img" aria-label="now"></svg></button>`);
    const names: string[] = [];
    for (const selector of ["#t", "#u", "#v", "#w"]) names.push((await inspect(selector)).a11y!.name);
    expect(names).toEqual(["Start", "Start", "Start now", "Start now"]);
  });

  const UNDER = "mail";
  // Every source axe names from. Each is a piece of a line, with what somebody typed or a word of the site in it.
  const SOURCES: Record<string, (v: string) => string> = {
    "its text": (v) => `<b>${v}</b>`,
    "a label": (v) => `<span role="img" aria-label="${v}"></span>`,
    "a label over other words": (v) => `<span role="img" aria-label="${v}">${UNDER}</span>`,
    "what another element says": (v) => `<span role="img" aria-labelledby="who"></span><template data-away><b id="who">${v}</b></template>`,
    "a title": (v) => `<span title="${v}"></span>`,
    "a picture": (v) => `<img src="data:," alt="${v}">`,
    "a drawing": (v) => `<svg role="img" width="9" height="9"><title>${v}</title></svg>`,
    "a button's value": (v) => `<input type="button" value="${v}">`,
    "an image button": (v) => `<input type="image" src="data:," alt="${v}">`,
    "an image button without a picture": (v) => `<input type="image" src="data:," value="${v}">`,
    "a placeholder": (v) => `<input placeholder="${v}">`,
    "a caption": (v) => `<figure style="display:inline"><figcaption style="display:inline">${v}</figcaption></figure>`,
    "a legend": (v) => `<fieldset style="display:inline"><legend>${v}</legend></fieldset>`,
    "the caption of a table": (v) => `<table style="display:inline-table"><caption>${v}</caption><tr><td></td></tr></table>`,
    "the summary of a table": (v) => `<table style="display:inline-table" summary="${v}"><tr><td></td></tr></table>`,
    "a list to choose from": (v) => `<select><option>${v}</option></select>`,
    "a style": (v) => `<style>.said::before { content: "${v}" }</style><span class="said"></span>`,
    "a style that shows an attribute": (v) => `<style>.said::before { content: attr(data-v) }</style><span class="said" data-v="${v}"></span>`,
    "a web component": (v) => `<x-said data-v="${v}"></x-said>`,
  };
  // Who has the name: the element with the piece in it, one that points to that, or a field with that as its label.
  const NAMED: Record<string, (inner: string) => string> = {
    "from what is in it": (inner) => `<div role="button" tabindex="0" id="t">${inner}</div>`,
    "from another element": (inner) => `<div id="of">${inner}</div><button id="t" aria-labelledby="of"></button>`,
    "from its label": (inner) => `<label for="t">${inner}</label><input type="checkbox" id="t">`,
  };
  interface Named { typed: string[]; body: string }
  // The names loupe gives each of these, on one page, without their spaces.
  const namesOf = async (all: Named[]): Promise<string[]> => {
    await visit(`<div id="fields"></div><div id="at"></div>`);
    return page.evaluate(async (all) => {
      customElements.define("x-editor", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = `<div contenteditable="true"><slot></slot></div>`; } });
      customElements.define("x-gauge", class extends HTMLElement { internals = Object.assign(this.attachInternals(), { role: "slider", ariaValueNow: "7" }); });
      customElements.define("x-said", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = `<i>${this.dataset["v"]}</i>`; } });
      const [fields, at] = [document.getElementById("fields")!, document.getElementById("at")!];
      const names: string[] = [];
      for (const { typed, body } of all) {
        fields.replaceChildren(...typed.map((value) => Object.assign(document.createElement("input"), { value })));
        at.innerHTML = body;
        for (const away of at.querySelectorAll<HTMLTemplateElement>("[data-away]")) at.append(away.content);
        names.push((await __loupe.inspect(document.getElementById("t")!)).a11y!.name.replace(/\s/g, ""));
      }
      return names;
    }, all);
  };
  // Each name has to be what the other page gives, on which nothing is typed.
  const wrongIn = async (all: Array<Named & { as: string }>): Promise<string[]> => {
    const names = await namesOf([...all, ...all.map(({ as }) => ({ typed: [], body: as }))]);
    return all.flatMap(({ typed, body }, i) => (names[i] === names[all.length + i] ? [] : [`${typed.join(" + ")}: ${body} is "${names[i]}" and not "${names[all.length + i]}"`]));
  };

  // The other value is in the word beside it, and in the one under it: "Mai" is in "mail".
  it.each(Object.keys(NAMED))("nothing typed is in a name %s, whichever source it comes from and whatever touches it", async (named) => {
    const all = Object.values(SOURCES).flatMap((source) =>
      [["lee@example.test", "Mai"], ["Mai", "lee@example.test"], ["Jane Doe", "Demo4471"]].flatMap((typed) =>
        [["", ""], ["Contact", ""], ["", "mail"], ["Contact", "mail"]].map(([before, after]) => ({ typed, body: NAMED[named]!(before + source(typed[0]!) + after), as: NAMED[named]!(before + source("") + after) })),
      ),
    );
    expect(await wrongIn(all)).toEqual([]);
  });

  it.each(Object.keys(NAMED))("a name %s keeps a word that only has the same letters in it, whichever source it comes from", async (named) => {
    const all = Object.values(SOURCES).flatMap((source) =>
      [["men", "menu"], ["art", "Start"], ["car", "Shopping cart"], ["sea", "Search"], ["set", "Settings"], ["Mai", "Contact mail"]].flatMap(([typed, word]) =>
        [["", ""], ["Now", ""], ["", "Reset all"]].map(([before, after]) => {
          const body = NAMED[named]!(before + source(word!) + after);
          return { typed: [typed!, "lee@example.test"], body, as: body };
        }),
      ),
    );
    expect(await wrongIn(all)).toEqual([]);
    // axe reads neither what a style adds nor, from inside such an element, what that points to.
    const said = await namesOf(Object.values(SOURCES).map((source) => ({ typed: ["men"], body: NAMED[named]!(source("menu")) })));
    expect(Object.keys(SOURCES).filter((_, i) => !said[i]!.includes("menu"))).toEqual([...(named === "from what is in it" ? [] : ["what another element says"]), "a style", "a style that shows an attribute"]);
  });

  // axe reads the words of a hidden text box past the texts of its own tree. Nobody has cleaned those, so none of
  // them stay. The number of a slider is known, and stays unless it is a copy.
  it("a name has nothing from a place loupe does not know, and the number of a slider stays", async () => {
    const hidden = `<div id="of" hidden>Contact<span role="textbox"><b>Jane</b>Doe</span>now</div><button id="t" aria-labelledby="of"></button>`;
    const slider = `<label for="t">Volume<span role="slider" aria-valuenow="4471"></span>now</label><input type="checkbox" id="t">`;
    // The first two pieces are a copy together, and the third is one of them alone.
    const again = `<div id="of" hidden>Contact<b>Jane</b><i>Doe</i><span role="textbox">Jane</span>now</div><button id="t" aria-labelledby="of"></button>`;
    const all = [{ typed: ["Jane"], body: hidden }, { typed: ["Joan"], body: hidden }, { typed: ["Jane Doe"], body: again }, { typed: ["4471"], body: slider }, { typed: ["4472"], body: slider }];
    expect(await namesOf(all)).toEqual(["Contactnow", "Contactnow", "Contactnow", "Volumenow", "Volume4471now"]);
    // When nobody has typed anything, there is nothing to clean.
    expect(await namesOf([{ typed: [], body: hidden }])).toEqual(["ContactJaneDoenow"]);
    // These are axe's own words, for a button without any.
    expect(await namesOf(["submit", "reset"].map((type) => ({ typed: ["sub", "set"], body: `<input type="${type}" id="t">` })))).toEqual(["Submit", "Reset"]);
  });

  // Too short to look for anywhere else, or only a part of what is typed there.
  it("what is in a field or an editor is in no name, however little of it", async () => {
    const editor = `<span contenteditable="true"><b id="part">Jo</b> writes</span>`;
    const all = [
      `<label for="t">Seat <input value="4B"> now</label><input type="checkbox" id="t">`,
      `<div id="of">Hi <span contenteditable="true">Jo</span> now</div><button id="t" aria-labelledby="of">x</button>`,
      `<div id="of">Hi <span contenteditable="true" role="textbox">Jo</span> now</div><button id="t" aria-labelledby="of">x</button>`,
      `${editor}<button id="t" aria-labelledby="part">Send</button>`,
      // The word is in a component in the editor, and the editor is in a component around the word.
      `<div id="of">Hi <span contenteditable="true"><x-said data-v="Jo"></x-said></span> now</div><button id="t" aria-labelledby="of">x</button>`,
      `<div id="of">Hi <x-editor>Jo</x-editor> now</div><button id="t" aria-labelledby="of">x</button>`,
      `<div id="of">Hi <x-editor><img src="data:," alt="Jo"></x-editor> now</div><button id="t" aria-labelledby="of">x</button>`,
      // axe reads this one past its own tree, because it is hidden.
      `<div id="of" hidden>Hi <span contenteditable="true" role="textbox">Jo</span> now</div><button id="t" aria-labelledby="of">x</button>`,
      // axe makes a number of these, and would write 0 for one that is gone.
      `<div id="of">Hi <span contenteditable="true"><span role="slider" aria-valuenow="9"></span><x-gauge></x-gauge></span> now</div><button id="t" aria-labelledby="of">x</button>`,
      // Something in an editor can still have a name itself.
      `<div contenteditable="true"><img id="t" src="data:," alt="Jo"></div>`,
      `<div id="of">Hi <x-editor><b>Jo</b></x-editor> now</div><button id="t" aria-labelledby="of">x</button>`,
    ];
    expect(await namesOf(all.map((body) => ({ typed: [], body })))).toEqual(["Seatnow", "Hinow", "Hinow", "Send", "Hinow", "Hinow", "Hinow", "Hinow", "Hinow", "Jo", "Hinow"]);
    // The same goes for the HTML and the text of something in there.
    expect(await page.evaluate(async () => {
      const { outerHTML, text } = await __loupe.inspect(document.querySelector("x-editor > b")!);
      return [outerHTML, text];
    })).toEqual(["<b></b>", undefined]);
  });

  // loupe marks the edges of what it has cleaned with a character that a page can have too, though only a script puts it there.
  it("the character loupe marks words with changes no name and lets nothing past when it is on the page", async () => {
    // 4471 is no copy of 447, and the number stays with or without that character.
    await visit(`<input aria-label="Seat" value="447"><button id="t"><span></span><span role="slider" aria-valuenow="4471"></span></button>`);
    for (const text of ["", "\0", " \0 ", "\0\0"]) {
      await page.evaluate((text) => void (document.querySelector("#t span")!.textContent = text), text);
      expect([text, (await inspect("#t")).a11y!.name]).toEqual([text, "4471"]);
    }
    // axe reads this one past what loupe marks.
    await visit(`<input aria-label="Seat" value="447"><div id="of" hidden><span role="textbox"></span></div><button id="t" aria-labelledby="of">x</button>`);
    await page.evaluate(() => void (document.querySelector("#of span")!.textContent = "\0Card4471\0"));
    expect((await inspect("#t")).a11y!.name).toBe("");
  });

  it("a copy that is spread over several pieces is in no name, and what else could name the element does", async () => {
    const all = [
      `<button id="t" title="Account"><b>Jane</b> <i>Doe</i></button>`,
      `<button id="t" title="Account" aria-label="Jane Doe"><b>Jane</b><i>Doe</i></button>`,
      `<button id="t" aria-label="Jane Doe">Account</button>`,
      `<button id="t">Hi<b>Jane</b><i>Doe</i>now</button>`,
      `<button id="t">Hi<img src="data:," alt="Jane"><i>Doe</i>now</button>`,
      `<button id="t"><b>Jane</b><i>Smith</i></button>`,
    ];
    expect(await namesOf(all.map((body) => ({ typed: ["Jane Doe"], body })))).toEqual(["Account", "Account", "Account", "Hinow", "Hinow", "JaneSmith"]);
  });

  it("there is no name, and loupe says that the check did not run, when axe's nodes are not what it expects", async () => {
    await visit(`${TYPED}<button id="t">Send${MARK}</button>`);
    await page.evaluate(brokenAxeScript(`setup: (el) => { axe.setup(el); return {}; }`));
    const { a11y, notChecked, score } = await inspect("#t");
    expect([a11y, score, notChecked]).toEqual([undefined, null, [expect.stringContaining("the check did not run")]]);
    // Nothing is left behind, and the next check says the same.
    expect((await inspect("#t")).notChecked).toEqual(notChecked);
    expect(await page.evaluate(() => "attr" in {})).toBe(false);
  });

  // loupe marks what axe reads while it works out a name. Nobody may see that in the name.
  // The first time nobody has typed anything, and the second time something that is in none of them.
  it.each([["", "nothing is typed"], ["zebra 99", "something else is typed"]])("a name with nothing typed in it is letter by letter the one axe gives, field: \"%s\", because %s", async (value) => {
    const contents = `import axe from "axe-core"; globalThis.axeName = (el) => { axe.setup(document.documentElement); try { return axe.commons.text.accessibleText(el); } finally { axe.teardown(); } };`;
    const { outputFiles } = buildSync({ stdin: { contents, resolveDir: fileURLToPath(new URL("../../extension", import.meta.url)), loader: "ts" }, bundle: true, format: "iife", write: false });
    const odd = [`<button id="t">  a\n\n b<b> c </b>&nbsp;<i>d</i>\t</button>`, `<button id="t" aria-label="  "> x <b></b> y</button>`, `<button id="t" title=" &nbsp; a  b "></button>`, `<button id="t"><span role="img" aria-label=" "></span><p> a</p><p>b </p>c</button>`, `<button id="t"><p> a</p>c</button>`, `<input id="t" type="image" alt="" value=" ">`, `<img id="t" src="data:," alt=" " title="x">`];
    // What axe takes from controls and from web components, and not from a text or an attribute.
    const values = [
      ...["slider", "progressbar", "scrollbar", "spinbutton"].flatMap((role) => ["50", " 5.50 ", "-3", "much"].map((n) => `<span role="${role}" aria-valuenow="${n}"></span>`)),
      `<ul role="listbox"><li role="option">No</li><li role="option" aria-selected="true">Yes  please</li></ul>`,
      `<div role="combobox"><ul role="listbox"><li role="option" aria-selected="true">Yes</li></ul></div>`,
      `<span role="textbox">Some  words</span>`,
      `<select><option>One</option><option selected>Two  words</option></select>`,
      `<progress value="3" max="9"></progress>`,
      `<x-inner></x-inner>`,
      `<x-outer></x-outer>`,
      `<x-gauge></x-gauge>`,
      // Nothing between them, so axe writes them as one.
      `<span role="slider" aria-valuenow="10"></span><span role="slider" aria-valuenow="50"></span>`,
      `<div role="slider" aria-valuenow="1"></div><div role="slider" aria-valuenow="1"></div><div role="slider" aria-valuenow="11"></div>`,
      `<span role="slider" aria-valuenow="50"></span><input type="submit">`,
      `<input type="submit"><input type="reset">`,
      `<x-gauge></x-gauge><input type="reset"><span role="spinbutton" aria-valuenow="2.50"></span><x-gauge></x-gauge>`,
    ];
    odd.push(...values.flatMap((value) => [`<label for="t">Now ${value} then</label><input type="checkbox" id="t">`, `<div id="of">Now${value}then</div><button id="t" aria-labelledby="of">x</button>`, `<button id="t">Now ${value}</button>`]));
    const all = [...odd, ...Object.values(SOURCES).flatMap((source) => Object.values(NAMED).map((named) => named(`Now ${source(" a  b ")} then`)))];
    await visit(`<input aria-label="Name" value="${value}"><div id="at"></div>`);
    await page.evaluate(outputFiles[0]!.text);
    await page.evaluate(() => {
      customElements.define("x-inner", class extends HTMLElement { internals = Object.assign(this.attachInternals(), { role: "img", ariaLabel: "From  inside" }); });
      customElements.define("x-outer", class extends HTMLElement { override ariaLabel = "From outside"; });
      customElements.define("x-gauge", class extends HTMLElement { internals = Object.assign(this.attachInternals(), { role: "slider", ariaValueNow: "7" }); });
    });
    const pairs = await page.evaluate(async (all) => {
      const out: string[][] = [];
      for (const body of all) {
        document.getElementById("at")!.innerHTML = body;
        const el = document.getElementById("t")!;
        const name = (globalThis as unknown as { axeName: (el: Element) => string }).axeName(el);
        out.push([(await __loupe.inspect(el)).a11y?.name ?? name, name.replace(/\s+/g, " ").trim()]);
      }
      return out;
    }, all);
    expect(pairs.map(([ours]) => ours)).toEqual(pairs.map(([, axes]) => axes));
    expect(pairs.filter(([ours]) => ours).length).toBeGreaterThan(50);
  });

  it("a message does not say it either when the page made the name of an attribute of it", async () => {
    await visit(`${TYPED}<p aria-${MARK}="x">y</p>`);
    expect((await page.evaluate(() => __loupe.audit())).findings.map((f) => f.message)).toContain("Invalid ARIA attribute name: aria-.");
  });

  // A library for lists to choose from keeps the choice in a field of its own, for the form.
  it("a field that nobody can type in takes no words off the page", async () => {
    await visit(`<div role="combobox" tabindex="0" aria-label="Status" aria-expanded="false">Active</div><input aria-hidden="true" tabindex="-1" style="opacity:0;pointer-events:none" value="active"><p id="t" title="active">3 active orders</p>`);
    expect(await inspect("#t")).toMatchObject({ text: "3 active orders", attrs: { title: "active" } });
    expect((await inspect("main")).outerHTML).not.toContain(`value="active"`);
  });
});

// A form answers with its field of that name, so "form.matches" is an <input> there. The names come from the
// browser, and not from a list by hand.
describe("a form with a field called like something loupe asks for", () => {
  interface Seen { name: string; scan: string; picks: string[]; after: string }
  const names = (): Promise<string[]> => page.evaluate(() => [...new Set([Element, Node, HTMLElement].flatMap((c) => Object.getOwnPropertyNames(c.prototype)))].filter((n) => n !== "constructor").sort());
  const run = (all: string[]): Promise<Seen[]> =>
    page.evaluate(async (all) => {
      const at = document.getElementById("at")!;
      const out: Seen[] = [];
      const said = async (work: () => unknown): Promise<string> => {
        try {
          const a = (await work()) as { score?: number | null; notChecked?: string[] } | undefined;
          return a && a.score === null ? (a.notChecked!.some((n) => /^Accessibility, because the check did not run/.test(n)) ? "said so" : "silent") : "ok";
        } catch (e) {
          return String(e);
        }
      };
      for (const name of all) {
        at.innerHTML = `<form><label>One <input name="${name}" value="3"></label><b id="in">x</b><button type="button" id="go">Go</button></form>`;
        const form = at.querySelector("form")!;
        const scan = await said(() => __loupe.audit());
        const picks = [];
        for (const work of [() => __loupe.inspect(document.getElementById("save")!), () => __loupe.inspect(document.getElementById("in")!), () => __loupe.inspect(document.getElementById("go")!), () => __loupe.inspect(form), () => __loupe.tabOrder(), () => __loupe.overflow(), () => __loupe.describe(form)]) picks.push(await said(work));
        at.innerHTML = "";
        out.push({ name, scan, picks, after: await said(() => __loupe.inspect(document.getElementById("save")!)) });
      }
      return out;
    }, all);

  // Two halves side by side would share one page, so they take turns and each has a limit of its own.
  it.each([0, 1, 2, 3])("is checked, or loupe says that it could not, and the next pick works (part %i)", async (part) => {
    await load(`<button id="save" style="height:50px">Save</button><div id="at"></div>`);
    const seen = await run((await names()).filter((_, i) => i % 4 === part));
    expect(seen.length).toBeGreaterThan(50);
    expect(seen.filter((s) => !/^(ok|said so)$/.test(s.scan) || s.picks.some((p) => !/^(ok|said so)$/.test(p)) || s.after !== "ok")).toEqual([]);
  });

  it("is checked in full where axe itself can", async () => {
    await load(`<button id="save" style="height:50px">Save</button><div id="at"></div>`);
    const seen = await run(["matches", "closest", "contains", "checkVisibility", "getBoundingClientRect", "textContent", "assignedSlot", "id", "children", "style", "animate", "scrollWidth"]);
    expect(seen.filter((s) => s.scan !== "ok" || s.picks.some((p) => p !== "ok"))).toEqual([]);
  });
});

describe("the exact element", () => {
  it("gives every element a selector that matches only it, with awkward ids, classes, depth and shadow roots", async () => {
    await load(
      `<section><p class="price px-2.5 w-[300px]">1</p></section><section><p class="price px-2.5 w-[300px]">2</p></section>
       <button id=":r1:" class="hover:bg-blue-500">Radix</button><b id="dup">x</b><b id="dup">y</b>
       <div><div><div><div><div><div><div><div><i>deep one</i></div></div></div></div></div></div></div></div>
       <div><div><div><div><div><div><div><div><i>deep two</i></div></div></div></div></div></div></div></div><my-card></my-card><svg><linearGradient></linearGradient></svg>`,
    );
    const wrong = await page.evaluate(() => {
      const root = document.querySelector("my-card")!.attachShadow({ mode: "open" });
      root.innerHTML = `<div><button>a</button></div><div><button>b</button><div><button>c</button></div></div>`;
      const all = [...document.querySelectorAll("*"), ...root.querySelectorAll("*")];
      return all.filter((el) => __loupe.find(__loupe.describe(el).selector) !== el).map((el) => el.outerHTML.slice(0, 80));
    });
    expect(wrong).toEqual([]);
  });

  it("changes the second card, not the first", async () => {
    const a = await audit(`<section><p class="price" style="color:#000">1.00</p></section><section><p class="price" style="color:#bbb">2.00</p></section>`);
    await fixAll(a);
    expect(await page.$$eval(".price", (els) => getComputedStyle(els[0]!).color)).toBe("rgb(0, 0, 0)");
    expect(failures(await page.evaluate(() => __loupe.audit()))).toEqual([]);
  });

  it("says when an element is gone, when a selector is vague, and when a change did nothing", async () => {
    await load(`<p class="x">a</p><p class="x">b</p><span id="s">inline</span>`, `#s{color:rgb(1, 2, 3)}`);
    const results = await page.evaluate(() =>
      __loupe
        .apply([
          { selector: "#gone", property: "color", to: "red" },
          { selector: ".x", property: "color", to: "red" },
          { selector: "p..x", property: "color", to: "red" },
          { selector: "#s", property: "min-height", to: "44px" },
          { selector: "#s", property: "color", to: "rgb(1, 2, 3)" },
          { selector: "#s", property: "color", to: "rgb(9, 9, 9)" },
        ])
        .map((r) => r.result),
    );
    expect(results).toEqual(["not found", "matches several", "not found", "no effect", "no effect", "applied"]);
  });

  it("leaves every other style of the element as it was, also single ones for its transitions", async () => {
    const styles = [
      "color:#bbb;transition-duration:0.5s",
      "color:#bbb;transition-property:color,opacity !important;transition-delay:1s",
      "color:#bbb;transition:color 2s ease-in 1s !important",
      "--t: color 3s;color:#bbb;transition:var(--t)",
      "color:#bbb",
    ];
    await load(styles.map((style) => `<p style="${style}">Pale</p>`).join(""));
    const [before, after, seen, running] = await page.evaluate(async () => {
      const els = [...document.querySelectorAll("p")];
      const all = () => els.map((el) => Object.fromEntries(Array.from(el.style, (name) => [name, `${el.style.getPropertyValue(name)} ${el.style.getPropertyPriority(name)}`])));
      const transitions = () => els.map((el) => { const s = getComputedStyle(el); return [s.transitionProperty, s.transitionDuration, s.transitionDelay, s.transitionTimingFunction].join(" / "); });
      const before = { styles: all(), transitions: transitions() };
      const { findings } = await __loupe.audit();
      const results = __loupe.apply(findings.filter((f) => f.fix).map((f) => ({ selector: f.selector, property: "color", to: "rgb(1, 2, 3)" })));
      if (results.length !== 5 || results.some((r) => r.result !== "applied")) throw new Error(JSON.stringify(results));
      return [before, { styles: all(), transitions: transitions() }, els.map((el) => getComputedStyle(el).color), document.getAnimations().length] as const;
    });
    expect(seen).toEqual(Array(5).fill("rgb(1, 2, 3)"));
    expect(running).toBe(0);
    expect(after.transitions).toEqual(before.transitions);
    expect(after.styles).toEqual(before.styles.map((style) => ({ ...style, color: "rgb(1, 2, 3) important" })));
  });

  it("sees the new value at once, even when the page animates the change", async () => {
    const a = await audit(`<p style="color:#bbb;transition:color 5s">Slow</p>`);
    expect(failures(await fixAll(a))).toEqual([]);
  });
});

describe("a drawing whose boxes are links", () => {
  // The way Mermaid 11 writes them.
  const DRAWING = `<svg width="300" height="60"><a id="old" xlink:href="/x"><rect width="100" height="30"/><text y="20">Start</text></a><a id="new" href="/y"><rect x="150" width="100" height="30"/></a><a id="none"><rect y="40" width="9" height="9"/></a></svg>`;
  it("gets the same notes about its links, whichever way their address is written", async () => {
    const a = await audit(DRAWING);
    expect(a.score).not.toBeNull();
    const noted = a.findings.filter((f) => f.ruleId === "target-size" && f.category === "note").map((f) => f.selector);
    expect(noted).toEqual(["#old", "#new"]);
  });
});

describe("a whole page", () => {
  it("reports every failing element and every note, and counts what it looked at", async () => {
    const a = await audit(
      `${`<img src="data:,">`.repeat(12)}<button tabindex="5" style="height:30px;width:60px">Go</button><div role="button" tabindex="0" style="height:50px">Fake</div><a href="/x" style="display:block;height:50px">click here</a>`,
    );
    expect(rules(a)).toEqual(Array(12).fill("axe:image-alt"));
    expect(new Set(a.findings.map((f) => f.selector)).size).toBeGreaterThanOrEqual(15);
    expect(new Set(rules(a, "note"))).toEqual(new Set(["target-size", "tabindex-order", "semantic-tag", "link-text"]));
    expect(a.checked).toBeGreaterThan(15);
  });

  it("looks inside open shadow roots", async () => {
    await load(`<my-card></my-card>`);
    const a = await page.evaluate(() => {
      document.querySelector("my-card")!.attachShadow({ mode: "open" }).innerHTML = `<button style="width:60px;height:60px"></button>`;
      return __loupe.audit();
    });
    expect(a.findings[0]).toMatchObject({ ruleId: "axe:button-name" });
    expect(a.findings[0]!.selector).toMatch(/my-card >>> /);
  });

  it("looks inside a form whose fields are called children and id", async () => {
    await load(`<form class="book"><input name="children" id="n" aria-label="Children"><input name="id" type="hidden"><a id="more" href="/x" style="display:block;height:50px">click here</a></form>`);
    const seen = await page.evaluate(async () => ({
      notes: (await __loupe.audit()).findings.map((f) => `${f.ruleId} ${f.selector}`),
      stops: __loupe.tabOrder().stops.map((s) => s.el.getAttribute("id")),
      form: __loupe.describe(document.querySelector("form")!),
      around: (await __loupe.inspect(document.querySelector("#more")!)).ancestors,
    }));
    expect(seen).toEqual({ notes: ["link-text #more"], stops: ["n", "more"], form: { selector: "form", label: "form.book" }, around: [{ tag: "main" }, { tag: "form", cls: "book" }] });
  });

  it("says that embedded frames were not checked", async () => {
    const a = await audit(`<iframe title="ad" srcdoc="<p style='color:#eee'>hi</p>" width="200" height="100"></iframe>`);
    expect(a.notChecked.join()).toMatch(/1 embedded frame/);
  });

  it("counts a frame that was picked itself, frames in web components, and none that is hidden", async () => {
    await load(`<div id="box"><iframe id="pay" title="pay" srcdoc="x"></iframe><x-pay></x-pay><iframe title="off" srcdoc="x" style="display:none"></iframe></div>`);
    await page.evaluate(() => void (document.querySelector("x-pay")!.attachShadow({ mode: "open" }).innerHTML = `<iframe title="card" srcdoc="x"></iframe>`));
    const frames = async (selector: string): Promise<string | undefined> => (await inspect(selector)).notChecked.find((n) => /frame/.test(n));
    expect(await frames("#pay")).toMatch(/^1 embedded frame\. Open it in a tab/);
    expect(await frames("x-pay")).toMatch(/^1 embedded frame\./);
    expect(await frames("#box")).toMatch(/^2 embedded frames\. Open them/);
    expect(await frames("h1")).toBeUndefined();
  });

  it("keeps unrelated failures after one is fixed", async () => {
    const a = await audit(`<button style="color:#bbb;background:#fff;border:0;width:60px;height:60px"><svg width="10" height="10"></svg></button><p style="color:#bbb">Pale</p>`);
    expect(rules(await fixAll(a))).toEqual(["axe:button-name"]);
  });

  it("does not score a page when the accessibility check could not run", async () => {
    await page.setContent(html(`<a href="/x" style="display:block;height:50px">click here</a>`));
    await page.evaluate(brokenAxeScript());
    const a = await page.evaluate(() => __loupe.audit());
    expect(a.score).toBeNull();
    expect(a.notChecked.join()).toMatch(/Accessibility, because the check did not run \(axe broke\)/);
    expect(rules(a, "note")).toEqual(["link-text"]);
  });

  it("runs one check at a time when several are asked for at once", async () => {
    await load(`<p id="p" style="color:#bbb">Pale</p>`);
    const scores = await page.evaluate(async () =>
      (await Promise.all([__loupe.audit(), __loupe.inspect(document.querySelector("#p")!), __loupe.audit()])).map((a) => a.score),
    );
    expect(scores).toEqual([88, 88, 88]);
  });
});

describe("the elements a check found", () => {
  it("stay the ones that are changed, whatever is added before them", async () => {
    await load(`<section><p>Basic</p></section><section><p style="color:#bbb">Pro</p></section>`);
    const [selector, results, colors] = await page.evaluate(async () => {
      const seen = { elements: new Map(), passed: [] };
      const { findings } = await __loupe.audit(undefined, seen);
      const change = { selector: findings[0]!.selector, property: "color", to: "rgb(1, 2, 3)" };
      document.querySelector("h1")!.insertAdjacentHTML("afterend", "<section><p>Free</p></section>");
      const applied = __loupe.apply([change], seen)[0]!.result;
      const colors = [...document.querySelectorAll("p")].map((p) => p.textContent + " " + getComputedStyle(p).color);
      document.querySelectorAll("p")[2]!.replaceWith(Object.assign(document.createElement("p"), { textContent: "Pro again" }));
      return [change.selector, [applied, __loupe.apply([change], seen)[0]!.result, __loupe.apply([{ ...change, selector: "#other" }], seen)[0]!.result], colors] as const;
    });
    expect(selector).toMatch(/section:nth-of-type\(2\)/);
    expect(results).toEqual(["applied", "not found", "not found"]);
    expect(colors).toEqual(["Free rgb(0, 0, 0)", "Basic rgb(0, 0, 0)", "Pro rgb(1, 2, 3)"]);
  });
});

describe("design notes are about what a visitor sees", () => {
  const seen = `<p style="font:16px Arial">Shown</p>`;
  it.each([
    ["not displayed", `<div style="display:none;font:15px Papyrus;color:#f00">Menu</div>`],
    ["invisible", `<div style="visibility:hidden;font:15px Papyrus">Menu</div>`],
    ["see-through", `<div style="opacity:0;font:15px Papyrus">Menu</div>`],
    ["for screen readers only", `<div style="position:absolute;width:1px;height:1px;overflow:hidden;font:15px Papyrus">Menu</div>`],
    ["around text that sets its own style", `<div style="font:15px Papyrus"><b style="font:16px Arial">Text</b></div>`],
  ])("and not about text that is %s", async (_name, hidden) => {
    const css = "h1{font:32px Arial} b{font-weight:400}";
    expect(rules(await audit(seen + hidden + `<p style="font:16px Tahoma">Also shown</p>`, css), "note")).toEqual([]);
    expect(rules(await audit(seen + `<p style="font:15px Papyrus">Shown too</p><p style="font:16px Tahoma">Also shown</p>`, css), "note")).toEqual(["font-variety", "type-scale"]);
  });
});

describe("notes about design tokens", () => {
  const system = { colors: ["#000000", "#2563eb"], fontSizes: [16, 32] };
  const odd = "font-size:11px;color:#0a0";
  it.each([
    ["shown", `<p style="${odd}">Text</p>`, ["system-color", "system-font-size"]],
    ["see-through", `<div style="opacity:0"><p style="${odd}">Text</p></div>`, []],
    ["for screen readers only", `<p style="${odd};position:absolute;width:1px;height:1px;overflow:hidden">Text</p>`, []],
    ["painted with nothing", `<p style="${odd};color:transparent">Text</p>`, []],
    ["cut out of a gradient", `<p style="${odd};color:transparent;background:linear-gradient(#00f,#0a0);-webkit-background-clip:text">Text</p>`, ["system-font-size"]],
    ["cut out of a gradient, with another color for old browsers", `<p style="${odd};-webkit-text-fill-color:transparent;background:linear-gradient(#00f,#0a0);-webkit-background-clip:text">Text</p>`, ["system-font-size"]],
    ["filled with a color of the palette", `<p style="${odd};-webkit-text-fill-color:#2563eb">Text</p>`, ["system-font-size"]],
    ["in a drawing", `<svg width="90" height="30" style="font-size:16px"><text y="20" fill="#2563eb" color="#0a0">Text</text></svg>`, []],
    ["in a drawing, in another color", `<svg width="90" height="30" style="font-size:16px"><text y="20" fill="#0a0" fill-opacity=".9">Text</text></svg>`, ["system-color"]],
    ["in a drawing and faded out", `<svg width="90" height="30" style="font-size:11px"><text y="20" fill="#0a0" fill-opacity="0">Text</text></svg>`, []],
    ["in a drawing that is faded out as a whole", `<svg width="90" height="30" style="font-size:11px"><g style="fill-opacity:0"><text y="20" fill="#0a0">Text</text></g></svg>`, []],
  ])("are about text that is %s only when a visitor sees it", async (_name, body, expected) => {
    await load(body, "h1{font-size:32px;color:#000}");
    const a = await page.evaluate((s) => __loupe.audit(s), system);
    expect(rules(a, "note").filter((r) => r.startsWith("system")).sort()).toEqual(expected);
  });
});

describe("the colors of a page", () => {
  it("are the ones its letters have, not the ones behind a gradient or in place of a fill", async () => {
    const spans = Array.from({ length: 12 }, (_, i) => `<b style="font-weight:400;color:rgb(${i * 9},0,0);-webkit-text-fill-color:#111">x</b><i style="font-style:normal;color:rgb(0,${i * 9},0);-webkit-text-fill-color:transparent;background:linear-gradient(#00f,#0a0);-webkit-background-clip:text">y</i>`).join("");
    expect(rules(await audit(`<p>${spans}</p>`, "*{color:#111}"), "note")).not.toContain("color-count");
    expect(rules(await audit(`<p>${spans.replaceAll("-webkit-text-fill-color:#111", "")}</p>`, "*{color:#111}"), "note")).toContain("color-count");
  });
});

it("the colors of labels in a drawing count only when they show", async () => {
  const labels = (opacity: number): string => `<svg width="900" height="30"><g fill-opacity="${opacity}">${Array.from({ length: 12 }, (_, i) => `<text x="${i * 60}" y="20" fill="rgb(${i * 9},0,0)">x${i}</text>`).join("")}</g></svg>`;
  expect(rules(await audit(labels(0), "*{color:#111}"), "note")).not.toContain("color-count");
  expect(rules(await audit(labels(1), "*{color:#111}"), "note")).toContain("color-count");
});

describe("a note about the palette", () => {
  it("never offers a color that could make text unreadable", async () => {
    await load(`<p style="color:#666">On white</p><p style="color:#666;background:#000">On black</p>`);
    const a = await page.evaluate(() => __loupe.audit({ colors: ["#000", "#fff"] }));
    const notes = a.findings.filter((f) => f.ruleId === "system-color");
    expect(notes.map((f) => [f.message, f.fix])).toEqual([["color rgb(102, 102, 102) is not in your palette. Nearest token is #fff. Before you use it, check that the text can still be read on what is behind it. Used in 2 places.", undefined]]);
  });
});

describe("sideways scrolling", () => {
  const wide = `<div id="wide" style="width:1600px;height:20px;background:#ccc"></div>`;
  it.each([
    ["body{overflow-x:hidden}", 0],
    ["html{overflow-x:hidden}", 0],
    ["html{overflow-x:clip}", 0],
    ["body{overflow-x:clip}", 0],
    ["html,body{overflow-x:hidden}", 0],
    ["", 1],
    ["html{overflow-x:auto}", 1],
  ])("with %j, loupe agrees with a real wheel", async (css, expected) => {
    await load(wide, css);
    await page.mouse.move(300, 300);
    await page.mouse.wheel(600, 0);
    await page.waitForTimeout(200);
    const { scrolled, found, documentWidth } = await page.evaluate(() => ({ scrolled: window.scrollX > 0, found: __loupe.overflowing().map((el) => el.id), documentWidth: __loupe.overflow().documentWidth }));
    expect(scrolled).toBe(expected === 1);
    expect(found).toEqual(expected ? ["wide"] : []);
    expect(documentWidth > 1000).toBe(expected === 1);
  });
});

describe("what makes a page scroll sideways", () => {
  const wide = (id: string, style = ""): string => `<div id="${id}" style="width:1100px;height:20px;background:#ccc;${style}"></div>`;
  const far = (id: string): string => `<div id="${id}" style="width:3000px;height:20px;background:#ccc"></div>`;
  it.each([
    ["a table that scrolls by itself", `<div style="overflow-x:auto">${far("table")}</div>${wide("banner")}`, "", ["banner"]],
    ["a carousel that is cut off", `<div style="overflow:hidden;width:300px"><div>${far("slides")}</div></div>${wide("banner")}`, "", ["banner"]],
    ["a cut off part placed by hand", `<div style="overflow:clip;position:relative;height:40px"><div id="slide" style="position:absolute;left:1500px;width:200px;height:20px">x</div></div>${wide("banner")}`, "", ["banner"]],
    ["a part that escapes what would cut it off", `<div style="overflow:hidden;height:40px"><div id="slide" style="position:absolute;left:900px;width:400px;height:20px">x</div></div>`, "", ["slide"]],
    ["a drawer that waits outside the window", `<div id="drawer" style="position:fixed;top:0;left:100%;width:300px"><p id="item">x</p></div>${wide("banner")}`, "", ["banner"]],
    ["a frame around everything that sticks out itself", `<div id="frame" style="width:1100px;overflow:hidden">${far("inside")}</div>`, "", ["frame"]],
    ["a component that cuts off what is put into it", `<x-clip>${far("inside")}</x-clip>${wide("banner")}`, "", ["banner"]],
    ["a page that reads from the right", `<div style="overflow:auto">${far("table")}</div>${wide("banner")}`, "html{direction:rtl}", ["banner"]],
    ["a body that reads from the right", wide("banner"), "body{direction:rtl}", ["banner"]],
    ["something that cannot be seen", wide("ghost", "visibility:hidden"), "", []],
    ...["contain:paint", "contain:layout", "contain:content", "contain:strict;height:30px", "content-visibility:auto"].map((style): [string, string, string, string[]] => [`a box with ${style}`, `<div style="${style};width:300px">${far("inside")}</div>${wide("banner")}`, "", ["banner"]]),
    ["a part placed by hand in a component that cuts it off", `<x-frame><div id="slide" style="position:absolute;left:1500px;width:200px;height:20px">x</div></x-frame>${wide("banner")}`, "", ["banner"]],
    ["a fixed part of a box that is moved", `<div style="transform:translateZ(0)"><div id="bar" style="position:fixed;left:900px;width:400px;height:20px">x</div></div>`, "", ["bar"]],
    ["a fixed part of a box with a filter", `<div style="filter:drop-shadow(0 0 2px #000)"><div id="bar" style="position:fixed;left:900px;width:400px;height:20px">x</div></div>`, "", ["bar"]],
    ["a fixed part that is cut off by the box it is in", `<div style="contain:paint;height:40px"><div id="bar" style="position:fixed;left:900px;width:3000px;height:20px">x</div></div>${wide("banner")}`, "", ["banner"]],
    // A box can leave room for shadows past the edge it cuts off at.
    ...["overflow:clip", "contain:paint", "overflow:clip;border:3px solid", "width:950px;overflow:clip;padding-right:20px;overflow-clip-margin:content-box 110px"].map((style): [string, string, string, string[]] => [
      `a card that shows a little of what sticks out, with ${style}`, `<div style="width:970px;overflow-clip-margin:90px;${style}">${far("shadow")}</div>`, "", ["shadow"]]),
    // Where that room does nothing, as in Chrome.
    ...["overflow:hidden", "overflow-x:clip", "overflow-x:clip;contain:content", "contain:layout paint", "content-visibility:auto"].map((style): [string, string, string, string[]] => [`a card without that room, with ${style}`, `<div style="width:970px;overflow-clip-margin:90px;${style}">${far("shadow")}</div>${wide("banner")}`, "", ["banner"]]),
    ["a card that shows nothing past the window", `<div style="width:900px;overflow:clip;overflow-clip-margin:40px">${far("shadow")}</div>${wide("banner")}`, "", ["banner"]],
    ["a card in one that cuts it off", `<div style="width:900px;overflow:hidden"><div style="overflow:clip;overflow-clip-margin:400px">${far("shadow")}</div></div>${wide("banner")}`, "", ["banner"]],
    ["a menu whose wrapper has no box", `<div style="overflow:hidden;width:140px;height:40px"><div style="display:contents;position:relative;will-change:transform;filter:blur(0)"><div id="menu" style="position:absolute;left:980px;width:120px;height:20px">x</div></div></div>`, "", ["menu"]],
    ["a menu whose wrapper has one", `<div style="overflow:hidden;width:140px;height:40px"><div style="position:relative"><div id="menu" style="position:absolute;left:980px;width:120px;height:20px">x</div></div></div>${wide("banner")}`, "", ["banner"]],
    ["a word that would cut off, if it were a box", `<span id="line" style="overflow:hidden;contain:paint"><i id="chip" style="display:inline-block;width:1100px;height:20px">x</i></span>`, "", ["line", "chip"]],
  ])("names only the cause, next to %s", async (_name, body, css, expected) => {
    await load(body, css);
    await page.evaluate(() => {
      for (const host of document.querySelectorAll("x-clip")) host.attachShadow({ mode: "open" }).innerHTML = `<div style="overflow:hidden"><slot></slot></div>`;
      for (const host of document.querySelectorAll("x-frame")) host.attachShadow({ mode: "open" }).innerHTML = `<div style="overflow:hidden;position:relative;height:40px"><slot></slot></div>`;
    });
    const found = await page.evaluate(() => ({ ids: __loupe.overflowing().map((el) => el.id), past: __loupe.pastTheEdge(), width: __loupe.overflow().documentWidth }));
    expect(found.ids).toEqual(expected);
    // The page does scroll, both ways of asking say so, and it stops when the cause is gone.
    await page.mouse.move(300, 300);
    await page.mouse.wheel(css.includes("rtl") ? -600 : 600, 0);
    await expect.poll(() => page.evaluate(() => Math.abs(window.scrollX))).toBeGreaterThan(50);
    expect([found.past > 50, found.width > 1050]).toEqual([true, true]);
    // Also from where it has been scrolled to.
    expect(await page.evaluate(() => __loupe.overflowing().map((el) => el.id))).toEqual(expected);
    if (!expected.length) return;
    expect(await page.evaluate((ids) => (ids.forEach((id) => document.getElementById(id)?.remove()), __loupe.pastTheEdge()), expected)).toBe(0);
  });
});

it("says how far something really sticks out, after what is cut off, and names the worst first", async () => {
  const track = (id: string, width: number): string => `<div style="width:970px;overflow:clip;overflow-clip-margin:40px"><div id="${id}" style="width:${width}px;height:20px">x</div></div>`;
  await load(`${track("one", 3000)}${track("two", 2500)}<div id="banner" style="width:1200px;height:20px">x</div>`, "body{margin:0} main{margin:0;padding:0}");
  const { documentWidth, overflow } = await page.evaluate(() => __loupe.overflow());
  expect(documentWidth).toBe(1200);
  expect(overflow.map((o) => [o.selector, Math.round(o.overflowBy)])).toEqual([["#banner", 200], ["#one", 10], ["#two", 10]]);
});

// What a style says about a box is in the pixels of the box itself, and what sticks out is measured in the window's.
it.each([
  ["zoomed", "zoom:2", 485, 50],
  ["scaled up", "transform:scale(2);transform-origin:0 0", 485, 50],
  ["scaled down, so that nothing of it sticks out", "transform:scale(.5);transform-origin:0 0", 1950, 0],
])("a box that is %s shows as far past its edge as it looks", async (_name, style, width, past) => {
  const rail = `<div style="width:${width}px;overflow:clip;overflow-clip-margin:40px;${style}"><div id="rail" style="width:9000px;height:20px">x</div></div>`;
  await load(rail, "body{margin:0} main{margin:0;padding:0} h1{margin:0}");
  // What Chrome itself says the page scrolls to for it.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - 1000)).toBe(past);
  await load(`${rail}<div id="banner" style="width:1030px;height:20px">x</div>`, "body{margin:0} main{margin:0;padding:0} h1{margin:0}");
  const { overflow } = await page.evaluate(() => __loupe.overflow());
  expect(overflow.map((o) => [o.selector, Math.round(o.overflowBy)])).toEqual(past ? [["#rail", past], ["#banner", 30]] : [["#banner", 30]]);
});

it("a drawer outside the window is no cause while the color blindness preview is on", async () => {
  await load(`<div id="drawer" style="position:fixed;top:0;left:100%;width:300px">x</div><div id="banner" style="width:1100px;height:20px"></div>`);
  await page.evaluate(() => (document.documentElement.style.filter = "url(#loupe-color-vision)"));
  expect(await page.evaluate(() => __loupe.overflowing().map((el) => el.id))).toEqual(["banner"]);
  await page.evaluate(() => (document.documentElement.style.filter = ""));
});

describe("the order of the Tab key", () => {
  const focus = (): Promise<string> =>
    page.evaluate(() => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return !el || el === document.body ? "" : el.id || el.localName;
    });
  // Presses the real key from the top until it comes back around.
  async function pressed(): Promise<string[]> {
    for (let i = 0; i < 20 && (await focus()); i++) await page.keyboard.press("Tab");
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      const id = await focus();
      if (!id && i === 0) continue; // it was past the last one already
      if (!id || ids.includes(id)) break;
      ids.push(id);
    }
    return ids;
  }
  const order = (): Promise<string[]> => page.evaluate(() => __loupe.tabOrder().stops.map((s) => s.el.id));

  it.each([
    ["hidden, inert and disabled things, radio groups, summaries and editable text", `
      <nav style="visibility:hidden"><a href="#" id="h1">x</a></nav><div hidden><button id="h2">x</button></div><section inert><button id="off">x</button></section>
      <button id="go">go</button><fieldset disabled><button id="fd">x</button></fieldset>
      <input type="radio" name="r" id="a"><input type="radio" name="r" id="b" checked><input type="radio" name="n" id="n1"><input type="radio" name="n" id="n2"><input type="radio" id="alone">
      <details id="d"><summary id="more">More</summary><a href="#" id="inside">x</a></details><details open><summary id="open">Open</summary><a href="#" id="shown">x</a></details>
      <div contenteditable="true" id="edit">text</div><div contenteditable="false" id="fixed">text</div><a id="nohref">x</a><a href="#" id="neg" tabindex="-1">x</a><button id="faint" style="opacity:0">x</button><button id="last">last</button>`],
    ["things a style switches off", `<button id="a">x</button><div style="interactivity:inert"><button id="off">x</button><p style="interactivity:auto"><button id="off2">x</button></p><input type="radio" name="r" id="r1" checked></div><input type="radio" name="r" id="r2"><button id="off3" style="interactivity:inert">x</button><div inert><p style="interactivity:auto"><button id="off4">x</button></p></div><button id="z">x</button>`],
    ["a manual order", `<button id="n1">1</button><button id="t3" tabindex="3">3</button><button id="t1" tabindex="1">1</button><button id="t1b" tabindex="1">1</button><div id="t0" tabindex="0">0</div>`],
    ["areas that scroll", `<div id="s1" style="overflow:auto;height:40px"><p style="height:200px">long</p></div><div id="s2" style="overflow:auto;height:40px"><button id="in" style="height:200px">x</button></div><div id="s3" style="overflow:hidden;height:40px"><p style="height:200px">cut</p></div><div id="s4" style="overflow-x:auto;width:80px"><pre style="width:400px">wide</pre></div><button id="z">z</button>`],
    ["radio groups whose chosen one cannot be reached", `
      <input type="radio" name="a" id="a1" checked disabled><input type="radio" name="a" id="a2"><input type="radio" name="a" id="a3">
      <input type="radio" name="b" id="b1" checked style="display:none"><input type="radio" name="b" id="b2">
      <div inert><input type="radio" name="c" id="c1" checked></div><input type="radio" name="c" id="c2">
      <input type="radio" name="d" id="d1" checked tabindex="-1"><input type="radio" name="d" id="d2">
      <input type="radio" name="e" id="e1" disabled><input type="radio" name="e" id="e2"><input type="radio" name="e" id="e3" checked><button id="end">x</button>`],
    ["editable areas inside each other", `
      <div contenteditable="true" id="outer">text <div contenteditable="true" id="same">x</div><a href="#" id="link">x</a><button id="tool">x</button>
      <div contenteditable="false">fixed <span contenteditable="plaintext-only" id="island">x</span><a href="#" id="link2">x</a></div></div><button id="end">x</button>`],
    ["details without a summary, and a tabindex with a plus", `<button id="b">x</button><details id="bare"><p>x</p></details><details open id="open"><a href="#" id="in">x</a></details><div id="plus" tabindex="+1">x</div><div id="word" tabindex="x">x</div>`],
  ])("matches real presses with %s", async (_name, body) => {
    await page.goto("about:blank"); // so the key starts at the top
    await load(body);
    const expected = await order();
    expect(expected.length).toBeGreaterThan(1);
    expect(await pressed()).toEqual(expected);
  });

  const DIALOG = `<dialog id="dlg"><button id="ok">ok</button><button id="no">no</button></dialog>`;
  const SHOW = `document.getElementById("dlg").showModal()`;
  it.each([
    ["an open dialog", `<button id="behind">x</button>${DIALOG}`, SHOW, ["ok", "no"]],
    ["a dialog inside a web component", `<button id="behind">x</button><x-dialog></x-dialog><button id="behind2">x</button>`,
      `const root = document.querySelector("x-dialog").attachShadow({ mode: "open" }); root.innerHTML = '${DIALOG}'; root.getElementById("dlg").showModal()`, ["ok", "no"]],
    ["two dialogs, the first in the HTML opened last", `<dialog id="late"><button id="yes">x</button></dialog>${DIALOG}`, `${SHOW}; late.showModal()`, ["yes"]],
    ["two dialogs and focus on neither", `<dialog id="late"><button id="yes">x</button></dialog>${DIALOG}`, `${SHOW}; late.showModal(); document.activeElement.blur()`, ["yes"]],
    ["a dialog that is open and that nobody can see", `<button id="behind">x</button>${DIALOG}`, `${SHOW}; dlg.style.display = "none"`, []],
    ["a dialog inside something that is switched off", `<button id="behind">x</button><div inert><button id="off">x</button>${DIALOG}</div>`, SHOW, ["ok", "no"]],
    ["one inside something that a style switches off, with a part of it switched off too", `<div style="interactivity:inert"><dialog id="dlg"><button id="ok">x</button><p style="interactivity:inert"><button id="off">x</button></p><p inert><button id="off2">x</button></p><button id="no">x</button></dialog></div>`, SHOW, ["ok", "no"]],
    ["nothing, when the page has switched off its root", `<style>body{all:initial;display:block}</style><button id="a">x</button><input id="b">`, `document.documentElement.inert = true`, []],
    ["a dialog on such a page", `<style>body{all:initial;display:block}</style><button id="a">x</button>${DIALOG}`, `document.documentElement.inert = true; ${SHOW}`, ["ok", "no"]],
    ["a dialog that is switched off itself", `<button id="behind">x</button><dialog id="dlg" inert><button id="ok">x</button></dialog>`, SHOW, []],
    ["a dialog opened from a dialog around it", `<dialog id="dlg"><button id="ok">ok</button><dialog id="sure"><button id="yes">x</button></dialog></dialog>`, `${SHOW}; sure.showModal()`, ["yes"]],
  ])("stays inside %s, as the real key does", async (_name, body, script, expected) => {
    await page.goto("about:blank");
    await load(body);
    await page.evaluate(script);
    expect(await order()).toEqual(expected);
    expect(await pressed()).toEqual(expected);
  });

  const MENU = `<div popover id="pop"><button id="m2" tabindex="0">x</button><button id="m1" tabindex="1">x</button><button popovertarget="pop" popovertargetaction="hide" id="close">x</button></div>`;
  it.each([
    ["by its button", `${MENU}<button id="menu" popovertarget="pop">x</button><button id="after">x</button>`],
    ["by a button with a command", `<button id="menu" commandfor="pop" command="show-popover">x</button><button id="after">x</button>${MENU}`],
    ["by the second of two buttons", `<button id="one" popovertarget="pop">x</button><button id="menu" popovertarget="pop">x</button><button id="after">x</button>${MENU}`],
    ["by a script", `<button id="menu" onclick="pop.showPopover()">x</button><button id="after">x</button>${MENU}<button id="end">x</button>`],
  ])("visits an open menu where the real key does, opened %s", async (_name, body) => {
    await page.goto("about:blank");
    await load(body);
    await page.click("#menu");
    const expected = await order();
    expect(expected).toContain("m1");
    expect(await pressed()).toEqual(expected);
  });

  it("says so when it cannot know the order, and only then", async () => {
    const unsure = async (body: string, script = "0"): Promise<string[]> => {
      await load(body);
      await page.evaluate(script);
      return page.evaluate(() => __loupe.tabOrder().unsure);
    };
    const row = (style: string): string => `<div style="${style}"><button id="a">a</button><button id="b">b</button></div>`;
    const flow = [expect.stringMatching(/^This page sets a reading order of its own \(reading-flow\)\. loupe does not follow it/)];
    expect(await unsure(row("display:flex;flex-direction:row-reverse;reading-flow:flex-visual"))).toEqual(flow);
    expect(await unsure(row("display:grid;reading-flow:grid-rows"))).toEqual(flow);
    expect(await unsure(row("display:flex;flex-direction:row-reverse"))).toEqual([]);
    expect(await unsure(`<div hidden>${row("display:flex;reading-flow:flex-visual")}</div>${row("")}`)).toEqual([]);
    // Opened before loupe was there.
    const menu = [expect.stringMatching(/^loupe does not know which button opened the menu/)];
    expect(await unsure(`<button popovertarget="pop">x</button><button popovertarget="pop">y</button>${MENU}`, "pop.showPopover()")).toEqual(menu);
    expect(await unsure(`<button popovertarget="pop">x</button>${MENU}`)).toEqual([]);
    // A script can name any button as the one that did, and says so only at that moment.
    expect(await unsure(`<button>x</button><div popover id="pop"><button>y</button></div>`, "pop.showPopover()")).toEqual(menu);
    // It does not matter for one with nothing to stop at, like a short message.
    expect(await unsure(`<button>x</button><div popover id="pop">Saved</div>`, "pop.showPopover()")).toEqual([]);
    // The order is set by what is around a slot, by the element that holds a web component, or by a slot.
    const root = (inner: string): string => `document.querySelector("x-r").attachShadow({ mode: "open" }).innerHTML = '${inner}'`;
    const FLOW = "display:flex;flex-direction:row-reverse;reading-flow:flex-visual";
    const two = `<button>a</button><button>b</button>`;
    expect(await unsure(`<x-r>${two}</x-r>`, root(`<div style="${FLOW}"><slot></slot></div>`))).toEqual(flow);
    expect(await unsure(`<x-r>${two}</x-r>`, root(`<slot style="${FLOW}"></slot>`))).toEqual(flow);
    expect(await unsure(`<x-r style="${FLOW}"></x-r>`, root(two))).toEqual(flow);
    expect(await unsure(`<x-r style="${FLOW}">${two}</x-r>`, root(`<slot></slot>`))).toEqual(flow);
    // What is embedded from another address does not say what it is.
    const embedded = [expect.stringMatching(/^loupe cannot tell if the Tab key stops at the embedded content on this page/)];
    expect(await unsure(`<embed src="about:blank#x">`)).toEqual(embedded);
    expect(await unsure(`<object data="data:text/html,x"></object>`)).toEqual(embedded);
    expect(await unsure(`<object data="data:none/none,x"><button>instead</button></object><embed>`)).toEqual([]);
  });

  it("matches real presses through open shadow roots, slots and their own orders", async () => {
    await page.goto("about:blank");
    await load(`<button id="a">a</button><x-card id="card"><button id="slotted">s</button><button id="slotted2">s</button></x-card><x-host id="host" tabindex="0"></x-host><x-skip id="skip" tabindex="-1"></x-skip><button id="first" tabindex="2">f</button><button id="z">z</button>`);
    await page.evaluate(() => {
      const fill = (id: string, inner: string): void => void (document.getElementById(id)!.attachShadow({ mode: "open" }).innerHTML = inner);
      fill("card", `<button id="c1">1</button><slot></slot><button id="c2" tabindex="1">2</button>`);
      fill("host", `<button id="i1">1</button>`);
      fill("skip", `<button id="s1">1</button>`);
    });
    expect(await order()).toEqual(["first", "a", "c2", "c1", "slotted", "slotted2", "host", "i1", "z"]);
    expect(await pressed()).toEqual(await order());
  });
});
