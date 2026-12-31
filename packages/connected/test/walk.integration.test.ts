import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { BrowserContext, Page } from "playwright";
import { createSelectionStore } from "../src/selection-store";
import { startBridge } from "../src/ws-bridge";
import { portOf } from "./helpers/daemon";
import { connectPanel, fitWindow, openBrowser, openPanel, Popover, scriptOf } from "./helpers/extension";
import { page as html, serve, type Site } from "./helpers/serve";
import { tempFolder } from "./helpers/temp";

// What the page, the panel and an agent know about one pick has to agree after any order of events. Three times
// something came back that should have been gone, and each time it was an order nobody had thought of. So this goes
// through them at random. A seed gives the same walk again: WALK_SEEDS=7,8 WALK_STEPS=60, and WALK_LOG=file for
// one line for each seed instead of an end at the first one that fails. WALK_WITHOUT="reload,back" leaves steps out, to
// see past a fault that is found.
const SEEDS = (process.env["WALK_SEEDS"] ?? "2,3").split(",").map(Number);
const STEPS = Number(process.env["WALK_STEPS"] ?? 20);
const LOG = process.env["WALK_LOG"];
const WITHOUT = (process.env["WALK_WITHOUT"] ?? "").split(",");

const PALE = "position:absolute;top:120px;margin:0;color:#bbb";
const PAGES = {
  "/walk": html(
    `<input aria-label="Card" value="4111 1111"><p id="one" style="${PALE};left:20px">First words</p><p id="two" style="${PALE};left:400px">Second words</p><p id="three" style="${PALE};left:750px">Third words</p><script>document.addEventListener("click", (e) => (document.documentElement.dataset.clicked = e.target.localName))</script>`,
  ),
  "/else": html(`<p>Another page</p>`),
  "/other": html(`<input aria-label="Name" value="Jane"><p id="far" style="${PALE};left:20px">Another tab</p>`),
};
const ELEMENTS = ["one", "two", "three"];

let site: Site;
let context: BrowserContext;
let bridge: ReturnType<typeof startBridge>;
let port: number;
// Whether the server of the walked page is there.
let isServed = true;
const store = createSelectionStore();
// How often an agent would have got something else than before.
let given = 0;
for (const name of ["set", "setPicture"] as const) {
  const real = store[name] as (what: never) => void;
  store[name] = (what) => (given++, real(what as never));
}
let project: string;
beforeAll(async () => {
  project = tempFolder("walk-project");
  site = await serve((req, res) => {
    const path = req.url!.split("?")[0]!;
    if (path === "/walk" && !isServed) return void req.socket.destroy();
    const body = PAGES[path as keyof typeof PAGES];
    res.writeHead(body ? 200 : 404, { "content-type": "text/html" }).end(body ?? "");
  });
  bridge = startBridge(0, store);
  port = await portOf(bridge);
  context = await openBrowser(port);
});
afterAll(async () => {
  await context?.close();
  await stopLoupe();
  await site?.close();
});
function startLoupe(): void {
  bridge = startBridge(port, store);
}
async function stopLoupe(): Promise<void> {
  for (const client of bridge?.clients ?? []) client.terminate();
  await new Promise<void>((r) => void bridge?.close(() => r()));
}

function dice(seed: number): () => number {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

type State = { pick: { pick: string; packet: { label: string } } | null };
const FIXED = /^Fixed on the page/;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Returns how often each step was taken.
async function walk(seed: number): Promise<string> {
  const random = dice(seed);
  const oneOf = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  store.set(null);
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${site.url}/walk`);
  const openOther = async (): Promise<[Page, Popover]> => {
    const tab = await context.newPage();
    await tab.goto(`${site.url}/other`);
    return [tab, await Popover.of(tab)];
  };
  let [other, otherPopover] = await openOther();
  const popover = await Popover.of(page);
  let loupe = await scriptOf(page);
  let panel = await openPanel(context);
  await page.bringToFront();

  // What has to be true now, whoever is asked.
  const now = {
    // The last pick that was finished on the address the page is at.
    pick: null as string | null,
    request: "",
    // A picture was asked for since that pick was last checked and since the panel was opened, and nothing took it out.
    added: false,
    connected: false,
    // The pick in the other tab, whether this panel has seen it, and whether it has a picture for it.
    far: false,
    sawFar: false,
    farAdded: false,
    // The tab whose pick was made last. An agent gets that one, until its page goes.
    last: null as "here" | "far" | null,
    // Whether loupe is running on this computer.
    running: true,
  };
  const isLinked = (): boolean => now.connected && now.running;
  const theirs = (): string | null => (!isLinked() || !now.last ? null : now.last === "far" ? "p#far" : `p#${now.pick!}`);
  const hasPicture = (): boolean => theirs() !== null && (now.last === "far" ? now.farAdded : now.added);
  // Where the page can go back to, and where it is. Two with another load between them are not the same page.
  const trail = [{ path: "/walk", load: 0 }];
  const here = (): (typeof trail)[number] => trail.at(-1)!;
  let address = 0;
  const news: Array<{ from: string; said: string }> = [];
  const steps: string[] = [];

  // ---------- what can be seen ----------
  const button = (name: string | RegExp) => panel.getByRole("button", { name });
  const has = (name: string | RegExp): Promise<boolean> => button(name).first().isVisible();
  // The color preview is off already, so this only asks the page what it is doing.
  const state = (): Promise<State | null> =>
    panel
      .evaluate(async (address) => {
        const { tabs } = (globalThis as unknown as { chrome: { tabs: { query(q: object): Promise<Array<{ id: number }>>; sendMessage(id: number, m: object): Promise<{ ok: unknown }> } } }).chrome;
        return (await tabs.sendMessage((await tabs.query({ url: `${address}/walk*` }))[0]!.id, { type: "vision", cvd: "" })).ok;
      }, site.url)
      .then((s) => s as State, () => null);
  const shown = () =>
    panel.evaluate(() => {
      const summary = document.getElementById("summary")!;
      return {
        title: summary.querySelector("h3")?.textContent ?? "",
        isEarlier: /from an earlier page/.test(summary.textContent ?? ""),
        picture: summary.querySelector("img")?.getAttribute("src") ?? null,
        busy: Boolean(summary.querySelector(".loading")) || /Taking a picture/.test(summary.textContent ?? ""),
        text: summary.textContent,
        found: document.getElementById("findings")!.textContent,
      };
    });
  const seen = async () => ({ panel: await shown(), page: await state(), agent: { packet: store.get(), request: store.getRequest() } });
  // Until nothing changes any more.
  async function settled(least: number): Promise<Awaited<ReturnType<typeof seen>>> {
    await wait(least);
    let last = "";
    for (let i = 0; ; i++) {
      const all = await seen();
      const text = JSON.stringify(all);
      if ((text === last && !all.panel.busy && all.page) || i > 60) return all;
      last = text;
      await wait(120);
    }
  }

  // ---------- the rules ----------
  async function broken(least: number): Promise<string[]> {
    const { panel: there, page: here, agent } = await settled(least);
    const wrong: string[] = [];
    const isPick = there.title.startsWith("p#") && !there.isEarlier;
    const { packet } = agent;
    // 1. An agent has a picture only while the panel shows the same one for the same pick, and somebody asked for it.
    // The one in the other tab the panel shows there.
    if (now.last === "here" && packet?.screenshot && !(isPick && there.picture === packet.screenshot && there.title === packet.label)) wrong.push("an agent has a picture that the panel does not show");
    if (packet?.screenshot && !hasPicture()) wrong.push("an agent has a picture that nobody asked for");
    if (there.picture && !now.added) wrong.push("the panel shows a picture that nobody asked for");
    if (now.added && !there.picture) wrong.push("the added picture is gone");
    if (hasPicture() && !packet?.screenshot) wrong.push("an agent does not get the added picture");
    // 2. The pick is the same one everywhere, or it is from an earlier page.
    const label = now.pick && `p#${now.pick}`;
    if ((here?.pick?.packet.label ?? null) !== label) wrong.push(`the page has ${here?.pick?.packet.label ?? "no pick"} and not ${label ?? "none"}`);
    if (isPick && there.title !== label) wrong.push(`the panel shows ${there.title} and not ${label ?? "none"}`);
    if ((packet?.label ?? null) !== theirs()) wrong.push(`an agent gets ${packet?.label ?? "no pick"} and not ${theirs() ?? "none"}`);
    const wish = now.last === "here" ? now.request : "";
    if (theirs() && (agent.request ?? "") !== wish) wrong.push(`an agent gets the request "${agent.request ?? ""}" and not "${wish}"`);
    // 3. A button for the pick does what it says. Adding, taking out and previewing are steps of the walk and say so there.
    if (isPick && (await panel.locator("#findings [data-do=locate]").count())) {
      await panel.locator("#findings [data-do=locate]").first().click();
      const said = await line(/^Outlined on the page/);
      if (said !== true) wrong.push(`Locate says "${said}"`);
    }
    return wrong;
  }
  // True when the line at the bottom says this in time, and what it says otherwise.
  async function line(words: RegExp): Promise<true | string> {
    for (let i = 0; i < 150; i++) {
      if (words.test(await panel.locator("#status").innerText())) return true;
      await wait(100);
    }
    return panel.locator("#status").innerText();
  }
  const promise = async (words: RegExp): Promise<void> => {
    const said = await line(words);
    if (said !== true) throw new Error(`the panel never said ${words}. It says "${said}"`);
  };

  // ---------- the steps ----------
  const startInspecting = async (): Promise<void> => {
    if (await has("Inspect element")) await button("Inspect element").click();
    await button("Stop inspecting").waitFor();
  };
  // Without a look at the first tab, because that would ask the page.
  const agentGets = async (): Promise<void> => {
    const isRight = (): boolean => (store.get()?.label ?? null) === theirs() && Boolean(store.get()?.screenshot) === hasPicture();
    for (let i = 0; i < 40 && !isRight(); i++) await wait(100);
    const { label, screenshot } = store.get() ?? {};
    if (!isRight()) throw new Error(`an agent gets ${label ?? "no pick"}, ${screenshot ? "with" : "without"} a picture, and not ${theirs() ?? "none"}`);
  };
  const lookAtOther = async (): Promise<void> => {
    await other.bringToFront();
    await wait(400);
    // A panel that was opened since then sees that pick for the first time. It is not a new one.
    if (now.far && !now.sawFar) now.last ??= "far";
    now.sawFar = true;
  };
  // Has loupe's next check of an element take longer, or fail.
  const nextCheck = (how: string): Promise<unknown> =>
    loupe(`(async () => { for (let i = 0; !globalThis.__loupe && i < 100; i++) await new Promise((r) => setTimeout(r, 20)); const real = __loupe.inspect; __loupe.inspect = async (...a) => { __loupe.inspect = real; ${how} return real(...a); }; })()`);
  const clickOn = async (id: string): Promise<void> => {
    await page.evaluate(() => document.querySelectorAll<HTMLElement>("p[id]").forEach((p) => (p.style.color = "#bbb")));
    await page.click(`#${id}`, { position: { x: 10, y: 5 } });
  };
  // The other tab has another page, or none.
  const farGone = (): void => void Object.assign(now, { far: false, farAdded: false, last: now.last === "far" ? null : now.last });
  // Closes the panel. After that nothing may take a click from the page.
  const closePanel = async (): Promise<void> => {
    await panel.close();
    await page.bringToFront();
    await wait(300);
    await loupe(`document.documentElement.removeAttribute("data-clicked")`);
    const { x, y } = heading;
    await page.mouse.click(x, y);
    await wait(150);
    const reached = await loupe(`document.documentElement.getAttribute("data-clicked")`);
    if (reached !== "h1" || (await popover.text())) throw new Error("the page still picks without a panel");
  };
  const reopenPanel = async (): Promise<void> => {
    panel = await openPanel(context);
    await listen();
    await page.bringToFront();
    await fitWindow(page);
    Object.assign(now, { added: false, connected: false, request: "", sawFar: false, farAdded: false, last: now.pick ? "here" : null });
  };
  const moved = (): void => void Object.assign(now, { pick: null, request: "", added: false, last: now.last === "here" ? null : now.last });
  const go = async (how: "pushState" | "replaceState"): Promise<void> => {
    const path = `/walk?at=${++address}`;
    const { load } = here();
    if (how === "replaceState") trail.pop();
    trail.push({ path, load });
    await page.evaluate(([path, how]) => history[how]({}, "", path), [path, how] as const);
  };
  // With that an agent gets it again, when it has no other.
  const checkedAgain = (): void => {
    now.added = false;
    if (now.pick) now.last ??= "here";
  };
  // Later steps can start while this one is still under way.
  let hurry = false;

  const STEP: Record<string, { can?: () => Promise<boolean> | boolean; often?: number; notAfter?: string[]; hurries?: boolean; do: () => Promise<void> }> = {
    pick: {
      often: 5,
      do: async () => {
        const id = oneOf(ELEMENTS);
        await startInspecting();
        await clickOn(id);
        await popover.waitFor(new RegExp(`p#${id}.*Copy for your agent`));
        Object.assign(now, { pick: id, request: "", added: false, last: "here" });
        await promise(new RegExp(`^Picked p#${id}`));
        // What the page said just then, to say it once more later.
        const heard = await panel.evaluate<string>("JSON.stringify(globalThis.heard ?? {})");
        news.push({ from: here().path, said: JSON.stringify({ ...(await state()), justPicked: true, ...(JSON.parse(heard) as object) }) });
      },
    },
    "a pick that is called off": {
      often: 3,
      hurries: true,
      do: async () => {
        await startInspecting();
        await nextCheck("await new Promise((r) => setTimeout(r, 1200));");
        await clickOn(oneOf(ELEMENTS));
        await popover.waitFor(/Checking/);
        const by = oneOf(["Escape", "Close", "Stop inspecting"]);
        steps.push(`(${by})`);
        if (by === "Escape") await page.keyboard.press("Escape");
        else if (by === "Close") await popover.press("close");
        else await button(by).click();
        // The check that was held is over, so it does not take the next one's place.
        if (!hurry) await wait(1300);
      },
    },
    "a pick that fails": {
      often: 2,
      do: async () => {
        await startInspecting();
        await nextCheck(`throw new Error("not now");`);
        await clickOn(oneOf(ELEMENTS));
        await popover.waitFor(/could not be checked/);
        if (random() < 0.5) await page.keyboard.press("Escape");
      },
    },
    "add a picture": {
      often: 9,
      can: () => has("Add a picture"),
      notAfter: ["preview in the panel", "preview in the page", "add a picture"],
      hurries: true,
      do: async () => {
        await wait(1100); // Chrome allows two a second
        await button("Add a picture").click();
        now.added = true;
        if (hurry) return;
        await promise(/^Picture added/);
        await button("Take it out").waitFor();
      },
    },
    "take it out": {
      often: 2,
      can: () => has("Take it out"),
      do: async () => {
        await button("Take it out").click();
        now.added = false;
        await promise(/^Picture taken out/);
      },
    },
    scan: {
      often: 2,
      hurries: true,
      do: async () => {
        await button("Scan page").click();
        now.added = false;
        if (!hurry) await promise(/^Checked/);
      },
    },
    "preview in the panel": {
      can: () => has(/^Preview fix/),
      hurries: true,
      do: async () => {
        await button(/^Preview fix/).first().click();
        checkedAgain();
        if (!hurry) await promise(FIXED);
      },
    },
    "preview in the page": {
      often: 2,
      can: async () => /Preview fix/.test(await popover.text()),
      hurries: true,
      do: async () => {
        await popover.press("preview");
        checkedAgain();
        if (!hurry) await promise(FIXED);
      },
    },
    "type a request": {
      can: async () => now.pick !== null && (await shown()).title === `p#${now.pick}` && !(await shown()).isEarlier,
      do: async () => {
        now.request = `Wish ${steps.length}`;
        await panel.getByLabel("What do you want changed?").fill(now.request);
        await wait(400);
      },
    },
    "move on": {
      do: async () => {
        await go("pushState");
        moved();
      },
    },
    "move on twice": {
      often: 2,
      do: async () => {
        const pause = oneOf([0, 60, 250]);
        const how = oneOf(["pushState", "replaceState"] as const);
        steps.push(`(${how} after ${pause} ms)`);
        await go("pushState");
        await wait(pause);
        await go(how);
        moved();
      },
    },
    "there and back at once": {
      do: async () => {
        await page.evaluate((n) => {
          const { href } = location;
          history.pushState({}, "", `/walk?at=${n}`);
          history.replaceState({}, "", href);
        }, ++address);
        trail.push(here());
        moved();
      },
    },
    back: {
      can: () => trail.length > 1,
      do: async () => {
        await page.evaluate(() => history.back());
        await wait(200);
        const { path, load } = trail.pop()!;
        // To the same address, and then nothing has changed.
        if (path !== here().path || load !== here().load) moved();
        if (load !== here().load) loupe = await scriptOf(page);
      },
    },
    reload: {
      do: async () => {
        await page.reload();
        loupe = await scriptOf(page);
        moved();
      },
    },
    "close the panel and open it": {
      often: 2,
      do: async () => {
        await closePanel();
        await reopenPanel();
      },
    },
    "change the mode": {
      often: 2,
      can: () => now.running,
      do: async () => {
        if (now.connected) await panel.getByRole("radio", { name: "Standalone" }).check();
        else await connectPanel(panel, project);
        now.connected = !now.connected;
      },
    },
    "look at another tab": {
      often: 2,
      notAfter: ["add a picture"],
      do: async () => {
        await lookAtOther();
        // An agent still has the last pick, with its picture.
        await agentGets();
        await page.bringToFront();
      },
    },
    "pick in another tab": {
      often: 2,
      notAfter: ["add a picture"],
      do: async () => {
        await lookAtOther();
        await startInspecting();
        await other.click("#far", { position: { x: 10, y: 5 } });
        await otherPopover.waitFor(/p#far.*Copy for your agent/);
        Object.assign(now, { far: true, farAdded: false, last: "far" });
        await promise(/^Picked p#far/);
        await agentGets();
        await page.bringToFront();
      },
    },
    "add a picture in another tab": {
      often: 3,
      can: () => now.far && !now.farAdded,
      notAfter: ["add a picture"],
      do: async () => {
        await lookAtOther();
        await wait(1100); // Chrome allows two a second
        await button("Add a picture").click();
        await promise(/^Picture added/);
        now.farAdded = true;
        await agentGets();
        await page.bringToFront();
      },
    },
    "the other tab is loaded again": {
      can: () => now.far,
      do: async () => {
        await other.reload();
        farGone();
        await agentGets();
      },
    },
    "the other tab is closed": {
      can: () => now.far,
      do: async () => {
        await other.close();
        farGone();
        await agentGets();
        [other, otherPopover] = await openOther();
        await page.bringToFront();
      },
    },
    "another page and back": {
      often: 3,
      do: async () => {
        await loupe("globalThis.wasKept = true");
        await page.goto(`${site.url}/else`);
        moved();
        await agentGets();
        const isAlone = random() < 0.3;
        if (isAlone) await panel.close();
        steps.push(isAlone ? "(without the panel)" : "(with the panel)");
        // Playwright does not see it come back.
        void page.goBack({ timeout: 500 }).catch(() => {});
        await wait(1200);
        loupe = await scriptOf(page);
        // Chrome does not have to keep it. Then it was loaded again.
        if (!(await loupe("globalThis.wasKept"))) trail.push({ path: trail.pop()!.path, load: steps.length });
        if (isAlone) {
          const { x, y } = heading;
          await page.mouse.click(x, y);
          await wait(150);
          if (await popover.text()) throw new Error("the page still picks without a panel");
          await reopenPanel();
        }
        await agentGets();
      },
    },
    "reload behind another tab": {
      often: 3,
      notAfter: ["add a picture"],
      do: async () => {
        await lookAtOther();
        isServed = random() < 0.3;
        steps.push(isServed ? "(the server is on)" : "(the server is off)");
        await page.reload().catch(() => {});
        moved();
        // Nobody looks at it, and all the same nothing of it is left.
        await agentGets();
        const wasServed = isServed;
        isServed = true;
        await page.bringToFront();
        if (!wasServed) {
          await page.waitForURL("chrome-error://**");
          await page.reload();
          // Chrome's own page was in between, so what is before it is loaded again on the way back.
          trail.push({ path: trail.pop()!.path, load: steps.length });
        }
        loupe = await scriptOf(page);
      },
    },
    "loupe on this computer stops": {
      can: () => isLinked(),
      do: async () => {
        await stopLoupe();
        now.running = false;
        await panel.getByText("Not connected", { exact: true }).and(panel.locator("#connection")).waitFor();
      },
    },
    "loupe on this computer starts": {
      often: 6,
      can: () => !now.running,
      do: async () => {
        startLoupe();
        now.running = true;
        if (now.connected) await panel.getByText("Connected", { exact: true }).and(panel.locator("#connection")).waitFor();
      },
    },
    "old news": {
      often: 3,
      can: () => news.length > 0,
      do: async () => {
        // Something the page once said when it was picked, or later. Then it does not count as made just now.
        const { from, said } = oneOf(news);
        steps.push(from === here().path ? "(from here)" : `(from ${from}, at ${here().path})`);
        const { justPicked, ...old } = JSON.parse(said) as Record<string, unknown>;
        if (random() < 0.5) Object.assign(old, { justPicked });
        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
        await worker.evaluate(`chrome.tabs.query({ url: "*://*/walk*" }).then(([tab]) => chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (m) => void chrome.runtime.sendMessage(JSON.parse(m)).catch(() => {}), args: [${JSON.stringify(JSON.stringify(old))}] }))`);
      },
    },
  };
  // A place on the page with nothing to pick.
  const box = (await page.locator("h1").boundingBox())!;
  const heading = { x: box.x + 5, y: box.y + 5 };
  // What the page says by itself, whatever it is made of.
  const listen = (): Promise<unknown> => panel.evaluate(`chrome.runtime.onMessage.addListener((m, sender) => void (sender.tab && (globalThis.heard = m)))`);
  await listen();
  if (random() < 0.5) {
    await connectPanel(panel, project);
    await page.bringToFront();
    now.connected = true;
    steps.push("Connected");
  }

  const names = Object.keys(STEP).filter((name) => !WITHOUT.includes(name)).flatMap((name) => Array<string>(STEP[name]!.often ?? 1).fill(name));
  let before = "";
  const taken: Record<string, number> = {};
  try {
    for (let i = 0; i < STEPS; ) {
      // Without a pick there is little that can go wrong, and without a connection an agent gets nothing.
      const likely = now.pick === null ? "pick" : isLinked() ? null : now.running ? "change the mode" : "loupe on this computer starts";
      const name = likely && names.includes(likely) && random() < 0.4 ? likely : oneOf(names);
      const step = STEP[name]!;
      if ((hurry && (step.notAfter?.includes(before) || (name === "take it out" && now.added))) || !(await (step.can?.() ?? true))) continue;
      const wasHurried: boolean = hurry;
      hurry = !wasHurried && Boolean(step.hurries) && random() < 0.35;
      steps.push(hurry ? `${name}, and at once` : name);
      given = 0;
      await step.do();
      taken[name] = (taken[name] ?? 0) + 1;
      before = name;
      i++;
      if (hurry) continue;
      let wrong = await broken(wasHurried ? 1500 : 250);
      // Once more, because this can be a slow computer.
      if (wrong.length) wrong = await broken(2000);
      // Not even for a moment.
      if (name === "old news" && !wasHurried && given) wrong.push("old news gives an agent something");
      if (wrong.length) throw new Error(wrong.join("; "));
    }
    return Object.entries(taken).map(([name, n]) => `${name} ${n}`).join(", ");
  } catch (e) {
    throw new Error(`Seed ${seed}, step ${steps.length}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}\n${steps.join(" > ")}`);
  } finally {
    isServed = true;
    if (!now.running) startLoupe();
    await panel.close().catch(() => {});
    await page.close();
    await other.close();
  }
}

it.each(SEEDS)("the page, the panel and an agent agree after every step of walk %i", async (seed) => {
  if (!LOG) return void (await walk(seed));
  const from = Date.now();
  const end = await walk(seed).then((steps) => `holds. ${steps}`, (e: unknown) => String(e));
  appendFileSync(LOG, `${seed}: ${end} (${Math.round((Date.now() - from) / 1000)} s)\n`);
  expect(end).toBeTruthy();
}, 400_000);
