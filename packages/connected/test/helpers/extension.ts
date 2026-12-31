import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type CDPSession, type Page } from "playwright";
import { onTestFinished } from "vitest";
import { EXTENSION_ID } from "@loupe/engine";
import { STEADY_LETTERS } from "../../src/browser";
import { tempFolder } from "./temp";

const BUILT = fileURLToPath(new URL("../../../extension/.output/chrome-mv3", import.meta.url));

// The real built extension in a real browser. Only the port is changed, in a copy, so a test never
// talks to a loupe that is running on this computer.
// `pixels` is how many the screen has for each one of the page's.
export async function openBrowser(bridgePort = 1, pixels = 1): Promise<BrowserContext> {
  const dir = tempFolder("extension");
  cpSync(BUILT, dir, { recursive: true });
  let changed = 0;
  for (const file of readdirSync(join(dir, "chunks"))) {
    const path = join(dir, "chunks", file);
    const code = readFileSync(path, "utf8");
    if (!code.includes("127.0.0.1:8791")) continue;
    writeFileSync(path, code.replaceAll("127.0.0.1:8791", `127.0.0.1:${bridgePort}`));
    changed++;
  }
  if (changed !== 1) throw new Error("expected the bridge address in exactly one built file");
  // The manifest names the one address the panel may talk to.
  const manifest = join(dir, "manifest.json");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("127.0.0.1:8791", `127.0.0.1:${bridgePort}`));
  // The full browser: the smaller headless one cannot load extensions.
  return chromium.launchPersistentContext(tempFolder("profile"), {
    channel: "chromium",
    headless: true,
    // Playwright can only pretend another screen, and then a picture of a tab still has the pixels of the real one.
    viewport: pixels === 1 ? { width: 1000, height: 800 } : null,
    // Playwright switches off what Chrome keeps for the Back button, and people have it.
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
    args: [STEADY_LETTERS, `--force-device-scale-factor=${pixels}`, "--window-size=1000,900", `--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
}

// The panel, opened as a tab. It follows whichever tab is in front, like the real one.
export async function openPanel(context: BrowserContext, width = 400): Promise<Page> {
  const panel = await context.newPage();
  await panel.setViewportSize({ width, height: 900 });
  await panel.goto(`chrome-extension://${EXTENSION_ID}/sidepanel.html`);
  // That made the window as narrow as a panel.
  for (const page of context.pages()) if (page !== panel) await fitWindow(page);
  return panel;
}

// Playwright only pretends that a page has its size once another one has changed the window, and a picture of a
// tab is of the real window. It does nothing for a size that it thinks it has.
export async function fitWindow(page: Page): Promise<void> {
  const size = page.viewportSize();
  if (!size) return;
  await page.setViewportSize({ ...size, height: size.height + 1 });
  await page.setViewportSize(size);
}

export async function connectPanel(panel: Page, folder: string): Promise<void> {
  await panel.getByRole("radio", { name: "Connected" }).check();
  // The panel remembers the last agent.
  await panel.getByRole("radio", { name: "Claude Code" }).check();
  await panel.getByLabel("Project folder").fill(folder);
  await panel.getByText("Connected", { exact: true }).and(panel.locator("#connection")).waitFor();
}

// Runs code as loupe's own script in a page, in the world it lives in.
export async function scriptOf(page: Page): Promise<(expression: string) => Promise<unknown>> {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  let world = 0;
  cdp.on("Runtime.executionContextCreated", ({ context: c }) => {
    if (c.origin === `chrome-extension://${EXTENSION_ID}` && (c.auxData as { frameId?: string }).frameId === frameTree.frame.id) world = c.id;
  });
  await cdp.send("Runtime.enable");
  for (let i = 0; !world && i < 100; i++) await page.waitForTimeout(50);
  return async (expression) => {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { contextId: world, expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
}

interface Node {
  nodeId: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: Node[];
  shadowRoots?: Node[];
}

// The popover sits in a closed shadow root, so scripts cannot reach it. The browser's own debugging
// connection can see it, and clicks it with a real mouse press.
export class Popover {
  private constructor(private readonly page: Page, private readonly cdp: CDPSession) {}
  static async of(page: Page): Promise<Popover> {
    return new Popover(page, await page.context().newCDPSession(page));
  }
  private async findAll(match: (n: Node) => boolean): Promise<Node[]> {
    const { root } = (await this.cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: Node };
    const search = (n: Node, inside: boolean): Node[] => {
      const here = inside || n.nodeName === "LOUPE-OVERLAY";
      return [...(here && match(n) ? [n] : []), ...[...(n.shadowRoots ?? []), ...(n.children ?? [])].flatMap((c) => search(c, here))];
    };
    return search(root, false);
  }
  private find = async (match: (n: Node) => boolean): Promise<Node | undefined> => (await this.findAll(match))[0];
  private attr = (n: Node, name: string): string | undefined => {
    const i = (n.attributes ?? []).indexOf(name);
    return i % 2 === 0 ? n.attributes![i + 1] : undefined;
  };
  private box = (): Promise<Node | undefined> => this.find((n) => this.attr(n, "class") === "popover" && this.attr(n, "hidden") === undefined);
  // Its text, or "" when it is closed.
  async text(): Promise<string> {
    const read = (n: Node): string => (n.nodeName === "#text" ? n.nodeValue : (n.children ?? []).map(read).join(" "));
    const box = await this.box();
    return box ? read(box).replace(/\s+/g, " ").trim() : "";
  }
  // Not while it is out of sight for a picture.
  async isSeen(): Promise<boolean> {
    return !(await this.find((n) => /\bunseen\b/.test(this.attr(n, "class") ?? ""))) && (await this.box()) !== undefined;
  }
  async waitFor(pattern: RegExp): Promise<string> {
    let text = "";
    for (let i = 0; i < 200; i++) {
      text = await this.text();
      if (pattern.test(text)) return text;
      await this.page.waitForTimeout(50);
    }
    throw new Error(`the popover never said ${pattern}. It says: "${text}"`);
  }
  async rect(): Promise<{ left: number; top: number; right: number; bottom: number }> {
    const { model } = await this.cdp.send("DOM.getBoxModel", { nodeId: (await this.box())!.nodeId });
    const [left, top, , , right, bottom] = model.border as [number, number, number, number, number, number, number, number];
    return { left, top, right, bottom };
  }
  // The middle of a button, to press it at a moment of one's own.
  async middleOf(action: string): Promise<{ x: number; y: number }> {
    const button = await this.find((n) => this.attr(n, "data-do") === action);
    if (!button) throw new Error(`the popover has no "${action}" button`);
    await this.cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId: button.nodeId });
    const { model } = await this.cdp.send("DOM.getBoxModel", { nodeId: button.nodeId });
    const [x1, y1, , , x2, y2] = model.border as [number, number, number, number, number, number];
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  }
  async press(action: string): Promise<void> {
    const { x, y } = await this.middleOf(action);
    await this.page.mouse.click(x, y);
  }
  // The size that is written on the outline, or "" without one.
  async size(): Promise<string> {
    return (await this.find((n) => /^size\b/.test(this.attr(n, "class") ?? "")))?.children?.[0]?.nodeValue ?? "";
  }
  marks = async (): Promise<number> => (await this.findAll((n) => this.attr(n, "class") === "mark")).length;
  // Everything loupe writes into the page from now on, also what is gone again at once. It stops with the test.
  async record(): Promise<() => Promise<string[]>> {
    const cdp = await this.page.context().newCDPSession(this.page);
    const words: string[] = [];
    cdp.on("DOM.childNodeInserted", ({ node }) => words.push(JSON.stringify(node)));
    cdp.on("DOM.setChildNodes", ({ nodes }) => words.push(JSON.stringify(nodes)));
    await cdp.send("DOM.enable");
    const keep = setInterval(() => void cdp.send("DOM.getDocument", { depth: -1, pierce: true }).catch(() => {}), 20);
    onTestFinished(() => clearInterval(keep));
    await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    return async () => (clearInterval(keep), await cdp.detach(), words);
  }
  picture = async (): Promise<string | undefined> => {
    const image = await this.find((n) => this.attr(n, "class") === "shot");
    return image && this.attr(image, "src");
  };
  has = async (tag: string): Promise<boolean> => (await this.find((n) => n.nodeName.toLowerCase() === tag)) !== undefined;
  // The numbers of the tab order, with the middle of each.
  async numbers(): Promise<Array<{ n: string; x: number; y: number }>> {
    const badges = await this.findAll((n) => /^order\b/.test(this.attr(n, "class") ?? ""));
    return Promise.all(
      badges.map(async (badge) => {
        const [x1, y1, , , x2, y2] = (await this.cdp.send("DOM.getBoxModel", { nodeId: badge.nodeId })).model.border as [number, number, number, number, number, number];
        return { n: badge.children![0]!.nodeValue, x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
      }),
    );
  }
  // Which button has focus, by what it does.
  async focused(): Promise<string | undefined> {
    const { nodes } = (await this.cdp.send("Accessibility.getFullAXTree")) as { nodes: Array<{ properties?: Array<{ name: string; value: { value: unknown } }>; name?: { value: string } }> };
    return nodes.filter((n) => n.properties?.some((p) => p.name === "focused" && p.value.value === true)).at(-1)?.name?.value;
  }
}
