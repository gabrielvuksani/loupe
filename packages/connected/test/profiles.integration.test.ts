import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PROFILES, renderProfiles } from "../src/render";
import { page, serve, type Site } from "./helpers/serve";

// Fine in light mode, too faint in dark mode. The missing alt text is there in both.
const CSS = `
  body { background: #fff; color: #1a1a1a; }
  @media (prefers-color-scheme: dark) { body { background: #111; color: #eaeaea; } .headline { color: #3a3a3a; } }`;

let site: Site;
beforeAll(async () => {
  site = await serve({ "/": page(`<p class="headline">Revenue is up.</p><img src="data:,">`, CSS) });
});
afterAll(() => site?.close());

const viewport = { width: 1280, height: 800 };

describe("renderProfiles", () => {
  it("separates what is wrong everywhere from what is wrong only in some looks", async () => {
    const { profiles, delta } = await renderProfiles(site.url, [
      { name: "light", viewport, colorScheme: "light" },
      { name: "dark", viewport, colorScheme: "dark" },
    ]);
    expect(delta.common.map((f) => f.ruleId)).toContain("axe:image-alt");
    const contrast = delta.divergent.find((f) => f.ruleId === "contrast");
    expect(contrast).toMatchObject({ in: ["dark"], notIn: ["light"] });
    expect(profiles[0]!.score!).toBeGreaterThan(profiles[1]!.score!);
  });

  it("checks phones in the dark by default too", () => {
    expect(DEFAULT_PROFILES.some((p) => p.viewport.width < 500 && p.colorScheme === "dark")).toBe(true);
  });
});
