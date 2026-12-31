import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderProfiles } from "../src/render";
import { runLighthouse } from "../src/lighthouse-adapter";
import { startAddressGuard } from "../src/address-guard";
import { page, serve, type Site } from "./helpers/serve";

// A real browser, pointed at the addresses that hand out cloud credentials: straight, through a
// redirect, through a script, and from inside a page.
const ONE = [{ name: "one", viewport: { width: 800, height: 600 } }];
const BLOCKED = ["http://169.254.169.254/", "http://[::ffff:169.254.169.254]/", "http://[fd00:ec2::254]/", "http://100.100.100.200/", "http://metadata.google.internal./"];

let site: Site;
beforeAll(async () => {
  site = await serve((req, res) => {
    const url = new URL(req.url!, "http://x");
    const to = url.searchParams.get("to") ?? "";
    if (url.pathname === "/redirect") res.writeHead(302, { location: to }).end();
    else if (url.pathname === "/script") res.writeHead(200, { "content-type": "text/html" }).end(`<script>location.href = ${JSON.stringify(to)}</script>`);
    else res.writeHead(200, { "content-type": "text/html" }).end(page(`<p>Fine</p>${to ? `<iframe title="f" src="${to}"></iframe><img alt="" src="${to}">` : ""}`));
  });
});
afterAll(() => site?.close());

describe("pages loupe will not open", () => {
  it.each(BLOCKED)("%s, straight and through a redirect", async (url) => {
    const started = Date.now();
    await expect(renderProfiles(url, ONE)).rejects.toThrow(/will not open/);
    await expect(renderProfiles(`${site.url}/redirect?to=${encodeURIComponent(url)}`, ONE)).rejects.toThrow(/will not open/);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("a redirect made by a script", async () => {
    await expect(renderProfiles(`${site.url}/script?to=${encodeURIComponent(BLOCKED[0]!)}`, ONE)).rejects.toThrow(/will not open/);
  });

  it("a frame or a picture inside a page: the page is still checked, and the report says so", async () => {
    const report = await renderProfiles(`${site.url}/?to=${encodeURIComponent(BLOCKED[0]!)}`, ONE);
    expect(report.profiles[0]!.checked).toBeGreaterThan(2);
    expect(report.profiles[0]!.notChecked.join()).toMatch(/169\.254\.169\.254/);
  });

  it("through Lighthouse", async () => {
    const guard = await startAddressGuard();
    await runLighthouse(`${site.url}/redirect?to=${encodeURIComponent(BLOCKED[0]!)}`, guard.url).catch(() => {});
    await guard.close();
    expect(guard.refused.length).toBeGreaterThan(0);
  });

  it("still opens a local dev server by address and by name", async () => {
    for (const host of ["127.0.0.1", "localhost"]) {
      const report = await renderProfiles(site.url.replace("127.0.0.1", host), ONE);
      expect(report.profiles[0]!.score).toBe(100);
    }
  });

  it("says plainly when nothing answers", async () => {
    await expect(renderProfiles("http://127.0.0.1:1/", ONE)).rejects.toThrow(/could not open.*Is the site running/s);
  });
});
