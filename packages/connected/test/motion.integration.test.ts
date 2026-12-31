import { afterAll, beforeAll, expect, it } from "vitest";
import { renderProfiles } from "../src/render";
import { page, serve, type Site } from "./helpers/serve";

const CSS = `
  @keyframes spin { to { transform: rotate(360deg); } }
  div { width: 40px; height: 40px; background: #444; }
  #always, #paused, #hidden { animation: spin 1s linear infinite; }
  #once { animation: spin .2s linear 1; }
  #hidden { visibility: hidden; }
  @media (prefers-reduced-motion: reduce) { #paused { animation-play-state: paused; } }
  @media (prefers-reduced-motion: no-preference) { #polite { animation: spin 1s linear infinite; } }`;

let site: Site;
beforeAll(async () => {
  site = await serve({ "/": page(["always", "paused", "hidden", "once", "polite"].map((id) => `<div id="${id}"></div>`).join(""), CSS) });
});
afterAll(() => site?.close());

it("flags only what still moves, and returns a picture only when asked", async () => {
  const profile = { name: "reduced", viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" as const };
  const [withPicture] = (await renderProfiles(site.url, [profile], { screenshots: true })).profiles;
  expect(withPicture!.findings.filter((f) => f.ruleId === "reduced-motion").map((f) => f.selector)).toEqual(["#always"]);
  expect(withPicture!.screenshot).toMatch(/^data:image\/png;base64,/);

  const [normal] = (await renderProfiles(site.url, [{ name: "normal", viewport: profile.viewport }])).profiles;
  expect(normal!.findings.filter((f) => f.ruleId === "reduced-motion")).toEqual([]);
  expect(normal!.screenshot).toBeUndefined();
});
