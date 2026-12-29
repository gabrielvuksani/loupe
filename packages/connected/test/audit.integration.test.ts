import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
