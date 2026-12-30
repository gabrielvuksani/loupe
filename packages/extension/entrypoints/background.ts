import { cropRect, isOfWindow } from "./lib/crop";
import { replyWith, type Picture, type ToBackground } from "./lib/messages";

const PICTURE_MARGIN = 6;
// How long a pick waits for its picture, long enough on a busy computer. A frame that never answers costs this
// much, and only the picture. Somebody who asked for one waits a little longer.
const PICTURE_LIMIT_MS = 1000;
const ASKED_LIMIT_MS = 4000;

export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
    const tab = sender.tab;
    if (tab?.id === undefined) return undefined;
    if (message.type === "load-checks") return replyWith(browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }).then(() => ({})), reply);
    if (message.type === "picture") return replyWith(picture(tab.id, tab.windowId, message), reply);
    if (message.type === "no-picture") {
      for (const end of underWay.get(tab.id) ?? []) end();
      reply({ ok: {} });
    }
    return undefined;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === "toggle-inspect") void toggleInspect();
  });
});

type Asked = Extract<ToBackground, { type: "picture" }>;

// How to end the pictures that are being taken, by tab. Nobody may want them any more.
const underWay = new Map<number, Set<() => void>>();

// A picture of one element, as the screen shows it. When something is typed anywhere on the page there is none,
// unless the person asked for it. Nor when the element is not on screen, or when its time is up.
async function picture(tabId: number, windowId: number, asked: Asked): Promise<Picture> {
  let isOver = false;
  let end = (): void => {};
  const ended = new Promise<void>((done) => {
    end = () => {
      isOver = true;
      done();
    };
  });
  const timer = setTimeout(end, asked.byPerson ? ASKED_LIMIT_MS : PICTURE_LIMIT_MS);
  const ends = underWay.get(tabId) ?? new Set();
  underWay.set(tabId, ends.add(end));
  // No answer in time is a doubt too.
  const mayShowTyping = async (): Promise<boolean> => !asked.byPerson && Promise.race([isAnythingTypedIn(tabId), ended.then(() => true)]);
  try {
    if (await mayShowTyping()) return { image: null, why: "typed" };
    const screen = await Promise.race([shoot(tabId, windowId, () => isOver), ended.then(() => null)]);
    // Again, because something can be typed or filled in at any moment.
    if (screen && (await mayShowTyping())) return { image: null, why: "typed" };
    const image = screen && (await crop(screen, asked));
    return image ? { image } : { image: null, why: "failed" };
  } finally {
    clearTimeout(timer);
    ends.delete(end);
    if (!ends.size) underWay.delete(tabId);
  }
}

// Asks every frame, now and not when it has loaded: some never do. One without an answer has no page to type in.
// It has gone, is only just loading, or shows an error of Chrome's own, as advertising that is blocked does. A
// page loupe has no access to does not get this far: Chrome gives no picture then.
async function isAnythingTypedIn(tabId: number): Promise<boolean> {
  const frames = await browser.scripting.executeScript({ target: { tabId, allFrames: true }, injectImmediately: true, files: ["/typed.js"] });
  return frames.find((f) => f.frameId === 0)?.result !== false || frames.some((f) => f.result === true);
}

// What the window shows. The picture is of whatever is in front in it. While it is taken, another tab can come to
// the front, also for a moment, and this one can be dragged out. Then there is none.
async function shoot(tabId: number, windowId: number, isOver: () => boolean): Promise<string | null> {
  let moved = false;
  const onActivated = (now: { tabId: number; windowId: number }): void => void (moved ||= now.windowId === windowId && now.tabId !== tabId);
  const onDetached = (id: number): void => void (moved ||= id === tabId);
  const isInFront = async (): Promise<boolean> => (await browser.tabs.query({ active: true, windowId }))[0]?.id === tabId && !moved;
  browser.tabs.onActivated.addListener(onActivated);
  browser.tabs.onDetached.addListener(onDetached);
  try {
    if (!(await isInFront()) || isOver()) return null;
    const screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    return (await isInFront()) ? screen : null;
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
    browser.tabs.onDetached.removeListener(onDetached);
  }
}

async function crop(screen: string, { rect, view, dpr }: Asked): Promise<string | null> {
  const image = await createImageBitmap(await (await fetch(screen)).blob());
  const { sx, sy, sw, sh } = cropRect(rect, dpr, image, PICTURE_MARGIN);
  if (!isOfWindow(image, view, dpr) || sw < 1 || sh < 1) return null;
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext("2d")!.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(binary)}`;
}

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
