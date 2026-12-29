import { OVERLAY_TAG } from "@loupe/engine";
import { cropRect } from "./lib/crop";
import { replyWith, type ToBackground } from "./lib/messages";

const PICTURE_MARGIN = 6;
// While the picture is taken: hide loupe's own drawing, and whatever people typed into fields.
const TYPED = `:is(input:not([type=submit], [type=button], [type=reset]), textarea):not(:placeholder-shown), [contenteditable]:not([contenteditable="false"])`;
const FOR_PICTURE = `${OVERLAY_TAG} { visibility: hidden !important; } :is(${TYPED}), :is(${TYPED}) * { -webkit-text-fill-color: transparent !important; caret-color: transparent !important; }`;

export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
    const tab = sender.tab;
    if (tab?.id === undefined) return undefined;
    if (message.type === "load-checks") return replyWith(browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }).then(() => ({})), reply);
    if (message.type === "picture") return replyWith(picture(tab.id, tab.windowId, message).then((image) => ({ image })), reply);
    return undefined;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === "toggle-inspect") void toggleInspect();
  });
});

// A picture of one element, or null when its tab is not the one on screen.
async function picture(tabId: number, windowId: number, { rect, dpr }: Extract<ToBackground, { type: "picture" }>): Promise<string | null> {
  const css = { target: { tabId }, css: FOR_PICTURE, origin: "USER" as const };
  let screen: string;
  await browser.scripting.insertCSS(css);
  try {
    // Two frames, so the page has been drawn without them.
    await browser.scripting.executeScript({
      target: { tabId },
      func: () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    });
    if (!(await isOnScreen(tabId))) return null;
    screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    if (!(await isOnScreen(tabId))) return null;
  } finally {
    await browser.scripting.removeCSS(css).catch(() => {});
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
