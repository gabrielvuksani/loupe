import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/mcp-server";
import { createSelectionStore } from "../src/selection-store";
import { packet } from "./helpers/daemon";

const store = createSelectionStore();
let client: Client;
beforeEach(async () => {
  store.set(null);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  await Promise.all([createServer(store).connect(b), client.connect(a)]);
});
afterEach(() => client.close());

type Part = { type: string; text?: string; data?: string; mimeType?: string };
const call = async (name: string, args = {}): Promise<Part[]> => (await client.callTool({ name, arguments: args })).content as Part[];
const text = async (name: string, args = {}): Promise<string> => (await call(name, args)).map((c) => c.text ?? "").join("\n");

describe("the MCP server", () => {
  it("has the version of the package it ships in", () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(client.getServerVersion()).toMatchObject({ name: "loupe", version });
  });

  it("lists every tool", async () => {
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "loupe_analyze_element",
      "loupe_analyze_responsive",
      "loupe_analyze_url",
      "loupe_get_selection",
      "loupe_reverify",
      "loupe_score_taste",
    ]);
  });

  it("leaves out the tools that need the panel when there is no panel to ask", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const alone = new Client({ name: "test", version: "0" }, { capabilities: {} });
    await Promise.all([createServer().connect(b), alone.connect(a)]);
    const names = (await alone.listTools()).tools.map((t) => t.name);
    expect(names).toContain("loupe_analyze_url");
    expect(names).not.toContain("loupe_get_selection");
    expect(names).not.toContain("loupe_score_taste");
    await alone.close();
  });

  it("checks a snapshot an agent wrote", async () => {
    const snapshot = { selector: ".ghost", tag: "button", text: "Tour", styles: { color: "rgb(174, 182, 194)", backgroundColor: "rgb(255, 255, 255)" } };
    expect(await text("loupe_analyze_element", { snapshot })).toMatch(/Low text contrast/);
    expect(await text("loupe_analyze_element", { snapshot: null })).toMatch(/needs a snapshot/);
  });

  it("says when nothing is selected", async () => {
    expect(await text("loupe_get_selection")).toMatch(/nothing is selected/i);
  });

  it("gives the selection, the request, the agent's own rating and the picture", async () => {
    store.set({ ...packet, screenshot: "data:image/png;base64,QUJD" });
    store.setRequest("make it bigger");
    await call("loupe_score_taste", { score: 7, notes: "clean but cramped" });
    const parts = await call("loupe_get_selection");
    expect(parts[0]!.text).toMatch(/main > button[\s\S]*User request: make it bigger[\s\S]*Taste: 7\/10[\s\S]*clean but cramped/);
    expect(parts[1]).toEqual({ type: "image", data: "QUJD", mimeType: "image/png" });
  });

  it("says why there is no picture, and gives the one that the user adds", async () => {
    store.set({ ...packet, noPicture: "typed" });
    const without = await call("loupe_get_selection");
    expect(without).toHaveLength(1);
    expect(without[0]!.text).toContain("There is no picture of it, because something is typed on the page and the user has not added one.");
    store.setPicture({ screenshot: "data:image/png;base64,QUJD" });
    const added = await call("loupe_get_selection");
    expect(added[0]!.text).not.toContain("There is no picture");
    expect(added[1]).toEqual({ type: "image", data: "QUJD", mimeType: "image/png" });
    store.setPicture({ noPicture: "typed" });
    expect(await call("loupe_get_selection")).toHaveLength(1);
  });

  it("does not give a request without the element it is about, and says why", async () => {
    store.set(packet);
    store.setRequest("a".repeat(50_000));
    const result = await client.callTool({ name: "loupe_get_selection", arguments: {} });
    expect(result.isError).toBe(true);
    expect((result.content as Part[])[0]!.text).toMatch(/The user's request is too long.*Ask them to make it shorter/);
  });

  it("refuses two profiles with one name, or one without, before it opens a browser", async () => {
    const viewport = { width: 390, height: 844 };
    const ask = (names: Array<string | undefined>): Promise<string> => text("loupe_analyze_responsive", { url: "http://localhost:1/", profiles: names.map((name) => ({ name, viewport })) });
    expect(await ask(["phone", "phone "])).toBe('Two profiles are called "phone". Give each one a name of its own.');
    expect(await ask(["phone", " "])).toBe("Every profile needs a name.");
    expect(await ask([undefined])).toBe("Every profile needs a name.");
  });

  it("answers a page it will not open with an error, not a crash", async () => {
    const result = await client.callTool({ name: "loupe_analyze_url", arguments: { url: "file:///etc/passwd" } });
    expect(result.isError).toBe(true);
    expect((result.content as Part[])[0]!.text).toMatch(/http and https/);
  });
});
