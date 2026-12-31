import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PROFILES, renderProfiles } from "../src/render";
import { page, serve, type Site } from "./helpers/serve";

// Fine in light mode, too faint in dark mode. The missing alt text is there in both.
const CSS = `
  body { background: #fff; color: #1a1a1a; }
  @media (prefers-color-scheme: dark) { body { background: #111; color: #eaeaea; } .headline { color: #3a3a3a; } }`;

// Muted text that fails in both themes, each with a fix of its own, and buttons that shrink on a phone.
const BOTH = `
  body { background: #fff; } p { color: #999; }
  button { display: block; width: 32px; height: 32px; padding: 0; border: 0; margin: 0; background: #111; color: #fff; }
  @media (max-width: 600px) { button { width: 16px; height: 18px; } }
  @media (prefers-color-scheme: dark) { body { background: #333; } h1 { color: #fff; } p { color: #777; } }`;
// Puts its own answer where loupe's checks would be, and breaks what they use.
const HOSTILE = `<p style="color:#bbb">Pale</p><script>
  const made = { findings: [{ ruleId: "x", title: "x", category: "a11y", severity: "<iframe src=/phish>", selector: "p", message: "x" }], score: 100, checked: 1, notChecked: [] };
  Object.defineProperty(window, "__loupe", { get: () => ({ audit: async () => made, overflow: () => ({ documentWidth: 1, overflow: [] }) }), set() {} });
  Element.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 }); Array.from = () => []; JSON.stringify = () => "{}";
</script>`;

let site: Site;
beforeAll(async () => {
  site = await serve((req, res) => {
    const send = (status: number, body: string): void => void res.writeHead(status, { "content-type": "text/html" }).end(body);
    switch (req.url) {
      case "/": return send(200, page(`<p class="headline">Revenue is up.</p><img src="data:,">`, CSS));
      case "/both": return send(200, page(`<p>Muted</p>${'<button aria-label="x"></button>'.repeat(3)}`, BOTH));
      case "/hostile": return send(200, page(HOSTILE));
      case "/account": return void res.writeHead(302, { location: "/login" }).end();
      case "/login": return send(200, page("<p>Sign in</p>"));
      default: return send(404, page("<p>Missing page</p>"));
    }
  });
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

  it("keeps a phone's failures apart from a desktop's notes, and gives each theme its own fix", async () => {
    const { profiles, delta } = await renderProfiles(`${site.url}/both`, [
      { name: "desktop light", viewport },
      { name: "phone light", viewport: { width: 390, height: 844 } },
      { name: "phone dark", viewport: { width: 390, height: 844 }, colorScheme: "dark" },
    ]);
    const targets = delta.divergent.filter((f) => f.ruleId === "target-size");
    expect(targets.filter((f) => f.category === "note").map((f) => f.in)).toEqual(Array(3).fill(["desktop light"]));
    expect(targets.filter((f) => f.category === "a11y").map((f) => f.in)).toEqual(Array(3).fill(["phone light", "phone dark"]));
    const contrast = delta.divergent.filter((f) => f.ruleId === "contrast");
    expect(contrast.map((f) => f.in)).toEqual([["desktop light", "phone light"], ["phone dark"]]);
    expect(contrast[0]!.fix!.changes[0]!.to).not.toBe(contrast[1]!.fix!.changes[0]!.to);
    expect(profiles[0]!.score!).toBeGreaterThan(profiles[1]!.score!);
  });

  it("gives its own answer on a page that tries to put another in its place", async () => {
    const { profiles } = await renderProfiles(`${site.url}/hostile`, [{ name: "one", viewport }]);
    expect(profiles[0]!.findings.map((f) => f.ruleId)).toEqual(["contrast"]);
    expect(profiles[0]!.score).toBe(88);
  });

  it.each([
    ["/gone", [expect.stringMatching(/error 404/)]],
    ["/account", [expect.stringMatching(/\/account led to .*\/login/)]],
    ["/", []],
  ])("says once when %s is not the page that was asked for, and checks it anyway", async (path, notices) => {
    const report = await renderProfiles(site.url + path, [{ name: "a", viewport }, { name: "b", viewport }]);
    expect(report.notices).toEqual(notices);
    expect(report.profiles[0]!.checked).toBeGreaterThan(2);
  });

  it("checks phones in the dark by default too", () => {
    expect(DEFAULT_PROFILES.some((p) => p.viewport.width < 500 && p.colorScheme === "dark")).toBe(true);
  });
});
