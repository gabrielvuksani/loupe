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
  const { probes, limited } = await probeFocus(page, await loadChecks(page));
  expect(probes.filter((p) => !p.changed).map((p) => p.selector)).toEqual(["#bad", "#badlink", "#last"]);
  expect(probes).toHaveLength(15);
  expect(limited).toBe(false);
  await page.close();
});

it("stops after a set number of controls and says so", async () => {
  const page = await browser.newPage();
  await page.setContent(html(Array.from({ length: 30 }, (_, i) => `<button id="b${i}">${i}</button>`).join("")));
  const { probes, limited } = await probeFocus(page, await loadChecks(page));
  expect(probes).toHaveLength(20);
  expect(limited).toBe(true);
  await page.close();
});
