import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import type { WebSocketServer } from "ws";
import { startBridge } from "../src/ws-bridge";
import { createSelectionStore, type SelectionStore } from "../src/selection-store";
import { EXTENSION_ORIGIN, packet, Panel, portOf } from "./helpers/daemon";
import { useFakeAgents, type FakeAgents } from "./helpers/fake-agents";
import { tempFolder } from "./helpers/temp";

let agents: FakeAgents;
let bridge: WebSocketServer;
let store: SelectionStore;
let port = 0;
async function start(token?: string): Promise<void> {
  store = createSelectionStore();
  bridge = startBridge(0, store, token);
  port = await portOf(bridge);
}
beforeEach(async () => {
  agents = useFakeAgents("echo working; sleep 1");
  await start();
});
afterEach(async () => {
  for (const c of bridge.clients) c.terminate();
  await new Promise<void>((r) => void bridge.close(() => r()));
  agents.restore();
});
const folder = (): string => tempFolder("bridge");

describe("who may connect", () => {
  it("only loupe's own extension: not a web page, another extension, or a program with no origin", async () => {
    expect(await Panel.open(port)).not.toBeNull();
    for (const origin of ["https://evil.example", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", `${EXTENSION_ORIGIN}.evil.example`, "null"]) {
      expect(await Panel.open(port, "", { origin }), origin).toBeNull();
    }
    expect(await Panel.open(port, "", {})).toBeNull();
  });

  it("only when asked for by a local name, so a website cannot point its own name here", async () => {
    expect(await Panel.open(port, "", { origin: EXTENSION_ORIGIN, headers: { host: `evil.example:${port}` } })).toBeNull();
    expect(await Panel.open(port, "", { origin: EXTENSION_ORIGIN, headers: { host: `localhost:${port}` } })).not.toBeNull();
  });

  it("only with the token, when one is set", async () => {
    await new Promise<void>((r) => void bridge.close(() => r()));
    await start("s3cret");
    expect(await Panel.open(port)).toBeNull();
    expect(await Panel.open(port, "?token=wrong")).toBeNull();
    expect(await Panel.open(port, "?token=s3cret")).not.toBeNull();
  });
});

describe("messages that make no sense", () => {
  it("get an answer or are dropped, and never stop the daemon", async () => {
    const panel = (await Panel.open(port))!;
    for (const raw of ["null", "not json", "[]", "3", '"x"', "{}"]) panel.socket.send(raw);
    expect((await panel.ask({ id: 1, type: "no-such-thing" }))["error"]).toMatch(/does not know/);
    expect((await panel.ask({ id: 2, type: "send", agent: "Claude Code", folder: folder(), packet: { selector: 3 } }))["error"]).toBeTruthy();
    expect((await panel.ask({ id: 3, type: "send", agent: "Claude Code", folder: folder() }))["error"]).toMatch(/nothing to send/i);
    expect((await panel.ask({ id: 4, type: "responsive" }))["error"]).toBeTruthy();
    expect(agents.starts()).toEqual([]);
  });

  it("survives a message that is too big", async () => {
    const panel = (await Panel.open(port))!;
    const closed = new Promise((r) => panel.socket.once("close", r));
    panel.socket.send(`"${"x".repeat(17_000_000)}"`);
    await closed;
    expect(await Panel.open(port)).not.toBeNull();
  });
});

describe("the selection", () => {
  it("is shared with agents that ask, and can be cleared", async () => {
    const panel = (await Panel.open(port))!;
    await panel.ask({ id: 1, type: "select", packet, request: "make it blue" });
    expect(store.get()?.selector).toBe("main > button");
    expect(store.getRequest()).toBe("make it blue");
    await panel.ask({ id: 2, type: "select", packet: null });
    expect(store.get()).toBeNull();
    expect(store.getRequest()).toBeNull();
  });
});

describe("the selection belongs to the panel that shared it", () => {
  const blog = { ...packet, selector: "article > h1" };
  const picked = (): string | undefined => store.get()?.selector;

  it("another panel cannot clear it, change its request, or push it out by connecting", async () => {
    const [one, two] = [(await Panel.open(port))!, (await Panel.open(port))!];
    await one.ask({ id: 1, type: "select", packet, request: "make it blue" });
    await two.ask({ id: 1, type: "select", packet: null });
    await two.ask({ id: 2, type: "request", request: "delete everything" });
    await two.ask({ id: 3, type: "select", packet: blog, again: true });
    expect([picked(), store.getRequest()]).toEqual([packet.selector, "make it blue"]);
    // A new pick is what the person did last, so that does take over.
    await two.ask({ id: 4, type: "select", packet: blog, request: "shorter" });
    expect([picked(), store.getRequest()]).toEqual([blog.selector, "shorter"]);
  });

  it("closing that panel takes it back, and closing another one does not", async () => {
    const [one, two] = [(await Panel.open(port))!, (await Panel.open(port))!];
    await one.ask({ id: 1, type: "select", packet });
    await two.ask({ id: 1, type: "select", packet: blog });
    one.socket.close();
    await new Promise((r) => one.socket.once("close", r));
    expect(picked()).toBe(blog.selector);
    two.socket.close();
    await expect.poll(picked).toBeUndefined();
    // A panel that comes back can share its pick again, because nobody else has.
    const back = (await Panel.open(port))!;
    await back.ask({ id: 1, type: "select", packet, request: "make it blue", again: true });
    expect([picked(), store.getRequest()]).toEqual([packet.selector, "make it blue"]);
  });

  it("a changed request keeps the agent's own rating, and a new pick does not", async () => {
    const panel = (await Panel.open(port))!;
    await panel.ask({ id: 1, type: "select", packet });
    store.setTaste({ score: 7, notes: "clean" });
    await panel.ask({ id: 2, type: "request", request: " make it blue " });
    expect([store.getRequest(), store.getTaste()?.score]).toEqual(["make it blue", 7]);
    await panel.ask({ id: 3, type: "select", packet: blog });
    expect([store.getRequest(), store.getTaste()]).toEqual([null, null]);
  });
});

describe("a picture that is added to the pick, or taken out", () => {
  const PICTURE = "data:image/png;base64,AA";
  const pictureOf = (): unknown[] => [store.get()?.screenshot, store.get()?.noPicture];

  it("changes the picture and nothing else", async () => {
    const panel = (await Panel.open(port))!;
    await panel.ask({ id: 1, type: "select", packet: { ...packet, noPicture: "typed" }, request: "make it blue" });
    store.setTaste({ score: 7, notes: "clean" });
    expect(pictureOf()).toEqual([undefined, "typed"]);
    await panel.ask({ id: 2, type: "picture", picture: { screenshot: PICTURE } });
    expect(pictureOf()).toEqual([PICTURE, undefined]);
    await panel.ask({ id: 3, type: "picture", picture: { noPicture: "typed" } });
    expect(pictureOf()).toEqual([undefined, "typed"]);
    expect([store.get()?.selector, store.getRequest(), store.getTaste()?.score]).toEqual([packet.selector, "make it blue", 7]);
  });

  it("only comes from the panel that shared the pick, and only while there is one", async () => {
    const [one, two] = [(await Panel.open(port))!, (await Panel.open(port))!];
    await one.ask({ id: 1, type: "picture", picture: { screenshot: PICTURE } });
    expect(store.get()).toBeNull();
    await one.ask({ id: 2, type: "select", packet: { ...packet, noPicture: "typed" } });
    await two.ask({ id: 1, type: "picture", picture: { screenshot: PICTURE } });
    expect(pictureOf()).toEqual([undefined, "typed"]);
  });
});

describe("sending work to an agent", () => {
  it("starts one agent in that folder, and tells every panel how it goes", async () => {
    const [one, two] = [(await Panel.open(port))!, (await Panel.open(port))!];
    const dir = folder();
    expect(await one.ask({ id: 1, type: "send", agent: "Claude Code", folder: dir, request: "make it blue", packet })).not.toHaveProperty("error");
    for (const panel of [one, two]) {
      await panel.next((m) => m.type === "job" && m["phase"] === "output" && /working/.test(String(m["chunk"])));
      expect(await panel.next((m) => m.type === "job" && m["phase"] === "ended")).toMatchObject({ agent: "Claude Code", folder: dir, end: "finished", files: null });
    }
    expect(agents.starts()).toEqual([{ agent: "claude", cwd: dir }]);
    expect(agents.prompt()).toMatch(/start of page data[\s\S]*Watch the tour[\s\S]*end of page data[\s\S]*make it blue/);
  });

  it("sends a whole page as one job", async () => {
    const panel = (await Panel.open(port))!;
    await panel.ask({ id: 1, type: "send", agent: "Codex", folder: folder(), page: { url: "https://x.test/", score: 60, findings: packet.findings } });
    await panel.next((m) => m["phase"] === "ended");
    expect(agents.starts()).toHaveLength(1);
    expect(agents.prompt()).toMatch(/Page check of https:\/\/x\.test\//);
  });

  it("refuses a second agent in the same folder, and says why", async () => {
    const [one, two] = [(await Panel.open(port))!, (await Panel.open(port))!];
    const dir = folder();
    await one.ask({ id: 1, type: "send", agent: "Claude Code", folder: dir, packet });
    expect((await two.ask({ id: 1, type: "send", agent: "Codex", folder: dir, packet }))["error"]).toMatch(/already working/);
    await one.next((m) => m["phase"] === "ended");
    expect(agents.starts()).toHaveLength(1);
  });

  it("explains an unknown agent and a bad folder, and starts nothing", async () => {
    const panel = (await Panel.open(port))!;
    expect((await panel.ask({ id: 1, type: "send", agent: "BogusAgent", folder: folder(), packet }))["error"]).toMatch(/BogusAgent/);
    expect(await panel.ask({ id: 2, type: "send", agent: "Claude Code", folder: "/no/such/folder", packet })).toMatchObject({ error: expect.stringMatching(/no folder at/), field: "folder" });
    expect((await panel.ask({ id: 3, type: "send", agent: "Claude Code", packet }))["error"]).toMatch(/project folder/i);
    expect(agents.starts()).toEqual([]);
  });

  it("refuses a request that is too long for a program to take, instead of cutting it", async () => {
    const panel = (await Panel.open(port))!;
    expect(await panel.ask({ id: 1, type: "send", agent: "Claude Code", folder: folder(), packet, request: "blue ".repeat(30_000) })).toMatchObject({ error: expect.stringMatching(/too long/), field: "request" });
    // Just short enough by itself, but then there is no room to say which element it is about.
    expect(await panel.ask({ id: 2, type: "send", agent: "Claude Code", folder: folder(), packet, request: "a".repeat(119_450) })).toMatchObject({ error: expect.stringMatching(/too long/), field: "request" });
    expect(agents.starts()).toEqual([]);
  });

  it("can be stopped from another panel, which learns about it when it connects", async () => {
    agents.restore();
    agents = useFakeAgents("sleep 30");
    const one = (await Panel.open(port))!;
    const dir = folder();
    await one.ask({ id: 1, type: "send", agent: "Claude Code", folder: dir, packet });
    const late = (await Panel.open(port))!;
    expect(await late.next((m) => m.type === "jobs")).toEqual({ type: "jobs", running: [{ agent: "Claude Code", folder: dir }] });
    await late.ask({ id: 1, type: "stop", folder: dir });
    expect(await one.next((m) => m["phase"] === "ended")).toMatchObject({ end: "stopped" });
  });
});
