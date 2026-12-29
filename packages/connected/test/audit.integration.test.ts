import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { Audit, ElementPacket } from "@loupe/engine";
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

// The same checks, with an axe that fails when it is run.
function brokenAxeScript(): string {
  const contents = `import axe from "axe-core"; import { createInPage } from "@loupe/engine/in-page";
    globalThis.__loupe = createInPage({ setup: axe.setup, teardown: axe.teardown, commons: axe.commons, run: () => Promise.reject(new Error("axe broke")) });`;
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

  it("sees the new value at once, even when the page animates the change", async () => {
    const a = await audit(`<p style="color:#bbb;transition:color 5s">Slow</p>`);
    expect(failures(await fixAll(a))).toEqual([]);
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
      stops: __loupe.tabStops().map((s) => s.el.getAttribute("id")),
      form: __loupe.describe(document.querySelector("form")!),
      around: (await __loupe.inspect(document.querySelector("#more")!)).ancestors,
    }));
    expect(seen).toEqual({ notes: ["link-text #more"], stops: ["n", "more"], form: { selector: "form", label: "form.book" }, around: [{ tag: "main" }, { tag: "form", cls: "book" }] });
  });

  it("says that embedded frames were not checked", async () => {
    const a = await audit(`<iframe title="ad" srcdoc="<p style='color:#eee'>hi</p>" width="200" height="100"></iframe>`);
    expect(a.notChecked.join()).toMatch(/1 embedded frame/);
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
      const seen = new Map();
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

describe("the order of the Tab key", () => {
  // Presses the real key until it comes back around.
  async function pressed(): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el === document.body ? "" : (el?.id ?? "");
      });
      if (!id || ids.includes(id)) break;
      ids.push(id);
    }
    return ids;
  }
  const order = (): Promise<string[]> => page.evaluate(() => __loupe.tabStops().map((s) => s.el.id));

  it.each([
    ["hidden, inert and disabled things, radio groups, summaries and editable text", `
      <nav style="visibility:hidden"><a href="#" id="h1">x</a></nav><div hidden><button id="h2">x</button></div><section inert><button id="off">x</button></section>
      <button id="go">go</button><fieldset disabled><button id="fd">x</button></fieldset>
      <input type="radio" name="r" id="a"><input type="radio" name="r" id="b" checked><input type="radio" name="n" id="n1"><input type="radio" name="n" id="n2"><input type="radio" id="alone">
      <details id="d"><summary id="more">More</summary><a href="#" id="inside">x</a></details><details open><summary id="open">Open</summary><a href="#" id="shown">x</a></details>
      <div contenteditable="true" id="edit">text</div><div contenteditable="false" id="fixed">text</div><a id="nohref">x</a><a href="#" id="neg" tabindex="-1">x</a><button id="faint" style="opacity:0">x</button><button id="last">last</button>`],
    ["a manual order", `<button id="n1">1</button><button id="t3" tabindex="3">3</button><button id="t1" tabindex="1">1</button><button id="t1b" tabindex="1">1</button><div id="t0" tabindex="0">0</div>`],
    ["areas that scroll", `<div id="s1" style="overflow:auto;height:40px"><p style="height:200px">long</p></div><div id="s2" style="overflow:auto;height:40px"><button id="in" style="height:200px">x</button></div><div id="s3" style="overflow:hidden;height:40px"><p style="height:200px">cut</p></div><div id="s4" style="overflow-x:auto;width:80px"><pre style="width:400px">wide</pre></div><button id="z">z</button>`],
    ["an open dialog", `<button id="behind">x</button><dialog id="dlg"><button id="ok">ok</button><button id="no">no</button></dialog><script>dlg.showModal()</script>`],
  ])("matches real presses with %s", async (_name, body) => {
    await page.goto("about:blank"); // so the key starts at the top
    await page.setContent(html(body));
    if (body.includes("<dialog")) await page.evaluate(() => { const d = document.querySelector("dialog")!; if (!d.open) d.showModal(); });
    await page.evaluate(inPageScript());
    const expected = await order();
    expect(expected.length).toBeGreaterThan(1);
    if (body.includes("<dialog")) {
      expect(expected).toEqual(["ok", "no"]);
      return;
    }
    expect(await pressed()).toEqual(expected);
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
