import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reverifyAfterFix } from "../src/render";
import { page, serve, type Site } from "./helpers/serve";

let site: Site;
beforeAll(async () => {
  site = await serve({
    "/": page(
      `<section><p class="price px-2.5">1.00</p></section><section><p class="price px-2.5" style="color:#aaa">2.00</p></section>
       <button id="radix-:r0:" class="hover:bg-blue-500" style="color:#aeb6c2;background:#fff;border:0;padding:20px">Tour</button><img src="data:,">`,
    ),
  });
});
afterAll(() => site?.close());

describe("reverifyAfterFix", () => {
  it("fixes the right elements, runs the same checks again, and keeps what is still wrong", async () => {
    const report = await reverifyAfterFix(site.url);
    const rules = (side: "before" | "after"): string[] => report[side].findings.filter((f) => f.category === "a11y").map((f) => f.ruleId);
    expect(rules("before").sort()).toEqual(["axe:image-alt", "contrast", "contrast"]);
    expect(rules("after")).toEqual(["axe:image-alt"]);
    expect(report.after.score!).toBeGreaterThan(report.before.score!);
    expect(report.after.score!).toBeLessThan(100);
    expect(report.applied.map((a) => a.result)).toEqual(["applied", "applied"]);
    // The change is visible in the picture too.
    expect(report.visualDelta.changedPixels).toBeGreaterThan(0);
    // Less than half of the window.
    expect(report.visualDelta.changedPixels).toBeLessThan((1280 * 720) / 2);
  });

  it("reports a fix whose element is not there, or that fits several, instead of passing over it", async () => {
    const fixes = [
      { selector: "#nope", property: "color", to: "red" },
      { selector: ".price", property: "color", to: "red" },
    ];
    const report = await reverifyAfterFix(site.url, fixes);
    expect(report.applied.map((a) => a.result)).toEqual(["not found", "matches several"]);
    expect(report.visualDelta.changedPixels).toBe(0);
    expect(report.after.score).toBe(report.before.score);
  });
});
