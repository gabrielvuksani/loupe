import { OVERLAY_TAG, VISION_FILTER_ID } from "@loupe/engine";
import { cropRect } from "./lib/crop";
import { replyWith, type ToBackground } from "./lib/messages";

// Only for the function below that runs in the page, where this is what Chrome calls it.
declare const chrome: { dom: { openOrClosedShadowRoot(el: HTMLElement): ShadowRoot | null } };

const PICTURE_MARGIN = 6;
// While the picture is taken: hide whatever people typed into fields, loupe's own drawing, and its
// color blindness preview.
const TYPED = `:is(input:not([type=submit], [type=button], [type=reset]), textarea):not(:placeholder-shown), [contenteditable]:not([contenteditable="false"])`;
const HIDE_TYPED = `:is(${TYPED}), :is(${TYPED}) * { -webkit-text-fill-color: transparent !important; caret-color: transparent !important; }`;
const FOR_PICTURE = `${HIDE_TYPED} ${OVERLAY_TAG} { visibility: hidden !important; } html[style*="${VISION_FILTER_ID}"] { filter: none !important; }`;

export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
    const tab = sender.tab;
    if (tab?.id === undefined) return undefined;
    if (message.type === "load-checks") return replyWith(browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }).then(() => ({})), reply);
    if (message.type === "picture") return replyWith(inTurn(() => picture(tab.id!, tab.windowId, message)).then((image) => ({ image })), reply);
    return undefined;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === "toggle-inspect") void toggleInspect();
  });
});

// One picture at a time. The end of one would show again what the next is still hiding.
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = last.then(job);
  last = next.catch(() => {});
  return next;
}

// A picture of one element, or null when its tab is not the one on screen.
async function picture(tabId: number, windowId: number, { rect, dpr }: Extract<ToBackground, { type: "picture" }>): Promise<string | null> {
  // Fields for a card number are often in a frame of their own.
  const target = { tabId, allFrames: true };
  const css = { target, css: FOR_PICTURE, origin: "USER" as const };
  let screen: string;
  await browser.scripting.insertCSS(css);
  try {
    await browser.scripting.executeScript({ target, func: hideInShadowRoots, args: [HIDE_TYPED] });
    if (!(await isOnScreen(tabId))) return null;
    screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    if (!(await isOnScreen(tabId))) return null;
  } finally {
    await browser.scripting.removeCSS(css).catch(() => {});
    await browser.scripting.executeScript({ target, func: showInShadowRoots }).catch(() => {});
  }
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

// These two run in the page. Styles for a page do not reach into its shadow roots, so each root gets
// them for the moment of the picture. The layer makes them win from the root's own styles.
async function hideInShadowRoots(css: string): Promise<void> {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`@layer { ${css} }`);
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
  Object.assign(globalThis, { __loupeHiding: { sheet, roots } });
  // Two frames, so everything has been drawn without them. A frame that is out of view never draws.
  await new Promise<void>((done) => {
    setTimeout(done, 200);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
}

function showInShadowRoots(): void {
  const { __loupeHiding: hiding } = globalThis as { __loupeHiding?: { sheet: CSSStyleSheet; roots: ShadowRoot[] } };
  for (const root of hiding?.roots ?? []) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== hiding!.sheet);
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
