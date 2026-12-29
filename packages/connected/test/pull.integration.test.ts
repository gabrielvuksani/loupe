import { afterAll, beforeAll, expect, it } from "vitest";
import type { Server } from "node:http";
import type { BrowserContext } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpMcp } from "../src/http-mcp";
import { createSelectionStore } from "../src/selection-store";
import { startBridge } from "../src/ws-bridge";
import { portOf } from "./helpers/daemon";
import { connectPanel, openBrowser, openPanel, Popover } from "./helpers/extension";
import { page as html, serve, type Site } from "./helpers/serve";

// The whole way from a click to an agent: the built extension in a real browser, the bridge, the
// shared selection, and an agent's own client over HTTP. Only the agent's decision to ask is missing.
let site: Site;
let bridge: ReturnType<typeof startBridge>;
let mcp: Server;
let context: BrowserContext;

beforeAll(async () => {
  const store = createSelectionStore();
  site = await serve({
    "/": html(
      `<button class="ghost">First</button><button class="ghost" id="second">Watch the tour</button>`,
      `body{margin:0} h1{margin:0;height:40px} .ghost{position:absolute;left:20px;top:100px;width:150px;height:50px;border:0;background:#fff;color:#aeb6c2} #second{left:200px;top:300px}`,
    ).replace(' id="second"', ' id="second" data-source="src/Hero.tsx:42"'),
  });
  bridge = startBridge(0, store);
  mcp = startHttpMcp(0, store);
  context = await openBrowser(await portOf(bridge));
});
afterAll(async () => {
  await context?.close();
  mcp?.closeAllConnections();
  await new Promise<void>((r) => void mcp?.close(() => r()));
  await new Promise<void>((r) => void bridge?.close(() => r()));
  await site?.close();
});

it("an element picked in the browser reaches an agent that asks, with the request and a picture", async () => {
  const page = await context.newPage();
  await page.goto(site.url);
  const panel = await openPanel(context);
  await page.bringToFront();
  await connectPanel(panel, "/tmp");
  await panel.getByRole("button", { name: "Inspect element" }).click();
  await panel.getByRole("button", { name: "Stop inspecting" }).waitFor();
  // One click. Nothing is repeated to hide a lost first message.
  await page.click("#second");
  await (await Popover.of(page)).waitFor(/Watch the tour.*Copy/);
  await panel.getByLabel("What do you want changed?").fill("make it the primary button");
  await panel.getByLabel("What do you want changed?").blur();

  const client = new Client({ name: "agent", version: "0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${await portOf(mcp)}/mcp`)));
  const ask = async () => (await client.callTool({ name: "loupe_get_selection", arguments: {} })).content as Array<{ type: string; text?: string; mimeType?: string; data?: string }>;
  await expect.poll(async () => (await ask())[0]!.text, { timeout: 5000 }).toContain("User request: make it the primary button");

  const [text, picture] = await ask();
  // This element, not the other .ghost.
  expect(text!.text).toContain("## button `#second`");
  expect(text!.text).toContain('Text: "Watch the tour"');
  expect(text!.text).toContain("Size: 150 x 50px at (200, 300)");
  expect(text!.text).toContain('Role: button, name "Watch the tour"');
  expect(text!.text).toContain("Source: src/Hero.tsx:42");
  expect(text!.text).toMatch(/Low text contrast: Text contrast is 2\.\d+:1/);
  expect(text!.text).toMatch(/color: rgb\(174, 182, 194\) -> rgb\(/);
  expect(picture).toMatchObject({ type: "image", mimeType: "image/png" });
  expect(picture!.data!.length).toBeGreaterThan(200);
  await client.close();
});
