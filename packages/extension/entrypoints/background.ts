import { VISION_FILTER_ID } from "@loupe/engine";
import { cropRect } from "./lib/crop";
import { replyWith, type ToBackground } from "./lib/messages";

// Only for the function below that runs in the page, where this is what Chrome calls it.
declare const chrome: { dom: { openOrClosedShadowRoot(el: HTMLElement): ShadowRoot | null } };

const PICTURE_MARGIN = 6;
// Long enough on a busy computer. A frame that never answers costs this much, and only the picture.
const PICTURE_LIMIT_MS = 1000;
const UNCOVER_LIMIT_MS = 200;

// While the picture is taken, nothing shows what people typed. A field keeps its box, and every way
// its letters can be painted is off. An editor can hold anything, so it is left out as a whole.
const FIELD = ":is(input:not([type=submit], [type=button], [type=reset]), textarea):not(:placeholder-shown)";
const EDITOR = ":read-write:not(input, textarea)";
const NO_LETTERS = "-webkit-text-fill-color: transparent !important; text-shadow: none !important; -webkit-text-stroke-width: 0 !important;";
// Without the end of the transitions the old color would stay on screen for a moment.
const COVERED = "{ opacity: 0 !important; transition: none !important; }";
const FOR_PICTURE = `
  ${FIELD} { ${NO_LETTERS} background-clip: border-box !important; caret-color: transparent !important; transition: none !important; }
  ${FIELD}::selection { ${NO_LETTERS} color: transparent !important; }
  ${FIELD}::-webkit-datetime-edit, ${EDITOR} ${COVERED}
  html[style*="${VISION_FILTER_ID}"] { filter: none !important; }`;
// How far a highlight reaches says how long the text is. Chrome only clears it for a style of the page.
const NO_HIGHLIGHT = `${FIELD}::selection { color: transparent !important; background: transparent !important; }`;

export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
    const tab = sender.tab;
    if (tab?.id === undefined) return undefined;
    if (message.type === "load-checks") return replyWith(browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }).then(() => ({})), reply);
    if (message.type === "picture") return replyWith(inTurn(tab.id, () => picture(tab.id!, tab.windowId, message)).then((image) => ({ image })), reply);
    if (message.type === "uncover") return replyWith(uncover(tab.id), reply);
    return undefined;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === "toggle-inspect") void toggleInspect();
  });
});

// One picture of a tab at a time. The end of one would show again what the next is still hiding.
const last = new Map<number, Promise<unknown>>();
function inTurn<T>(tabId: number, job: () => Promise<T>): Promise<T> {
  const next = (last.get(tabId) ?? Promise.resolve()).then(job);
  const settled = next.catch(() => {}).then(() => void (last.get(tabId) === settled && last.delete(tabId)));
  last.set(tabId, settled);
  return next;
}

// Fields for a card number are often in a frame of their own.
const everyFrame = (tabId: number) => ({ tabId, allFrames: true });
const styles = (tabId: number) => [
  { target: everyFrame(tabId), css: FOR_PICTURE, origin: "USER" as const },
  { target: everyFrame(tabId), css: NO_HIGHLIGHT, origin: "AUTHOR" as const },
];

// What is on screen in this tab, without what people typed. Null when it is not on screen, when
// something typed could still be seen, or when a frame takes too long.
async function screenOf(tabId: number, windowId: number): Promise<string | null> {
  const take = async (): Promise<string | null> => {
    await Promise.all(styles(tabId).map((css) => browser.scripting.insertCSS(css)));
    // Now, and not when the frame has loaded: some never do.
    const frames = await browser.scripting.executeScript({ target: everyFrame(tabId), injectImmediately: true, func: coverInShadowRoots, args: [`${FIELD}, ${EDITOR}`, COVERED, PICTURE_LIMIT_MS] });
    // A frame without an answer has gone, or is loading another page, as advertising often does.
    if (frames.some((f) => f.result === false) || !(await isOnScreen(tabId))) return null;
    const screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    return (await isOnScreen(tabId)) ? screen : null;
  };
  try {
    return await Promise.race([take(), nothingAfter(PICTURE_LIMIT_MS)]);
  } finally {
    // The check that follows reads the page's styles, so these have to be gone. A frame that is late
    // with everything else is late with this too, and is not waited for.
    await Promise.race([uncover(tabId).catch(() => {}), nothingAfter(UNCOVER_LIMIT_MS)]);
  }
}
const nothingAfter = (ms: number): Promise<null> => new Promise((r) => setTimeout(() => r(null), ms));

const uncover = (tabId: number): Promise<unknown> =>
  Promise.all([
    ...styles(tabId).map((css) => browser.scripting.removeCSS(css)),
    browser.scripting.executeScript({ target: everyFrame(tabId), injectImmediately: true, func: () => (globalThis as { __loupeUncover?: () => void }).__loupeUncover?.() }),
  ]);

// A picture of one element.
async function picture(tabId: number, windowId: number, { rect, dpr }: Extract<ToBackground, { type: "picture" }>): Promise<string | null> {
  const screen = await screenOf(tabId, windowId);
  if (!screen) return null;
  const image = await createImageBitmap(await (await fetch(screen)).blob());
  const { sx, sy, sw, sh } = cropRect(rect, dpr, image, PICTURE_MARGIN);
  if (sw < 1 || sh < 1) return null;
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext("2d")!.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(binary)}`;
}

// Runs in every frame. Styles put into a page leave what its shadow roots already show as it is, so
// each root gets its own for the moment of the picture. The layer makes them win from the root's own
// styles. The answer is whether everything typed is out of sight, once that has been drawn.
async function coverInShadowRoots(typed: string, covered: string, limit: number): Promise<boolean> {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`@layer { ${typed} ${covered} }`);
  const roots: ShadowRoot[] = [];
  const look = (within: Document | ShadowRoot): void => {
    for (const el of within.querySelectorAll<HTMLElement>("*")) {
      const root = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
      if (!root) continue;
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      roots.push(root);
      look(root);
    }
  };
  look(document);
  const uncover = (): void => {
    for (const root of roots.splice(0)) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
  };
  Object.assign(globalThis, { __loupeUncover: uncover });
  // In case nobody asks for it: this frame can be so late that the picture is long over.
  setTimeout(uncover, limit);
  // Two frames, so everything has been drawn without them. A frame that is out of view never draws.
  await new Promise<void>((done) => {
    setTimeout(done, 200);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
  return roots.every((root) => [...root.querySelectorAll(typed)].every((el) => getComputedStyle(el).opacity === "0"));
}

const isOnScreen = async (tabId: number): Promise<boolean> => (await browser.tabs.get(tabId)).active;

// The keyboard shortcut. It works without the panel, and on tabs that were open before loupe was.
async function toggleInspect(): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  const toggle = { type: "toggle-inspect" };
  try {
    await browser.tabs.sendMessage(tab.id, toggle);
  } catch {
    await browser.scripting
      .executeScript({ target: { tabId: tab.id }, files: ["/content-scripts/content.js"] })
      .then(() => browser.tabs.sendMessage(tab.id!, toggle))
      .catch(() => {}); // a page loupe cannot reach, like Chrome's own
  }
}
