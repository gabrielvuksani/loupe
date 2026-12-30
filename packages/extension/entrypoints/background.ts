import type { Cover, CoverOptions } from "./lib/cover";
import { cropRect } from "./lib/crop";
import { replyWith, type Picture, type ToBackground } from "./lib/messages";

const PICTURE_MARGIN = 6;
// Long enough on a busy computer. It starts when a picture is asked for. A frame that never answers
// costs this much, and only the picture.
const PICTURE_LIMIT_MS = 1000;
const UNCOVER_LIMIT_MS = 200;

export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

  browser.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
    const tab = sender.tab;
    if (tab?.id === undefined) return undefined;
    if (message.type === "load-checks") return replyWith(browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["/in-page.js"] }).then(() => ({})), reply);
    if (message.type === "picture") return replyWith(picture(tab.id, tab.windowId, message), reply);
    if (message.type === "cover") return void reply({ ok: looks.get(tab.id) ?? null });
    if (message.type === "no-picture") return replyWith(callOff(tab.id), reply);
    return undefined;
  });

  browser.commands.onCommand.addListener((command) => {
    if (command === "toggle-inspect") void toggleInspect();
  });
});

type Asked = Extract<ToBackground, { type: "picture" }>;

// One picture of a tab at a time. The end of one would show again what the next is still hiding.
const last = new Map<number, Promise<unknown>>();
function inTurn<T>(tabId: number, job: () => Promise<T>): Promise<T> {
  const next = (last.get(tabId) ?? Promise.resolve()).then(job);
  const settled = next.catch(() => {}).then(() => void (last.get(tabId) === settled && last.delete(tabId)));
  last.set(tabId, settled);
  return next;
}

// What the script in the frames of a tab is to do now. Nothing, once a look at them is over.
const looks = new Map<number, CoverOptions>();

// How to end the pictures that are waiting or being taken, by tab.
const underWay = new Map<number, Set<() => void>>();
// Nobody wants them any more, or Chrome ended this script halfway through one.
async function callOff(tabId: number): Promise<void> {
  for (const end of underWay.get(tabId) ?? []) end();
  await uncover(tabId);
}

// A picture of one element, without what people typed. Null when it is not on screen, when something
// typed could still be seen, or when its time is up. After that nothing more is hidden or taken.
async function picture(tabId: number, windowId: number, asked: Asked): Promise<Picture> {
  const until = Date.now() + PICTURE_LIMIT_MS;
  let over = false;
  let started = false;
  let end = (): void => {};
  const ended = new Promise<null>((done) => {
    end = () => {
      over = true;
      done(null);
    };
  });
  const timer = setTimeout(end, PICTURE_LIMIT_MS);
  const ends = underWay.get(tabId) ?? new Set();
  underWay.set(tabId, ends.add(end));
  const job = inTurn(tabId, async () => {
    if (over) return null;
    started = true;
    try {
      return await Promise.race([take(tabId, windowId, asked, until, () => over), ended]);
    } finally {
      looks.delete(tabId);
      // The check that follows reads the page's styles, so nothing may be hidden by then.
      await uncover(tabId);
    }
  });
  try {
    await Promise.race([job, ended]);
    const taken = started ? await job : null;
    return taken ?? { image: null, fieldsLeftOut: false };
  } finally {
    clearTimeout(timer);
    ends.delete(end);
    if (!ends.size) underWay.delete(tabId);
  }
}

async function take(tabId: number, windowId: number, { rect, dpr }: Asked, until: number, isOver: () => boolean): Promise<Picture | null> {
  const around = (room: number): CoverOptions["area"] => ({ left: rect.left - room, top: rect.top - room, right: rect.left + rect.width + room, bottom: rect.top + rect.height + room });
  // The picture is of whatever is in front in the window. While it is taken, another tab can come to the
  // front, also for a moment, and this one can be dragged out.
  let moved = false;
  const onActivated = (now: { tabId: number; windowId: number }): void => void (moved ||= now.windowId === windowId && now.tabId !== tabId);
  const onDetached = (id: number): void => void (moved ||= id === tabId);
  const isInFront = async (): Promise<boolean> => (await browser.tabs.query({ active: true, windowId }))[0]?.id === tabId && !moved;
  // Null when a frame said no, when something typed could be in the picture, or when the page itself said
  // nothing. Another frame without an answer has gone, or is loading another page, as advertising often does.
  const look = async (hide: boolean): Promise<{ fieldsLeftOut: boolean } | null> => {
    const options: CoverOptions = { hide, until, grace: UNCOVER_LIMIT_MS, picked: around(0), area: around(PICTURE_MARGIN) };
    looks.set(tabId, options);
    try {
      // Now, and not when a frame has loaded: some never do.
      const frames = await browser.scripting.executeScript({ target: everyFrame(tabId), injectImmediately: true, files: ["/cover.js"] });
      const covers = frames.flatMap((f) => (f.result as Cover | null | undefined) || []);
      const page = covers.find((c) => c.isTop);
      if (!page || frames.some((f) => f.result === false)) return null;
      const inPicture = covers.filter((c) => c.isTop || page.frameInArea);
      return inPicture.some((c) => c.unsure) ? null : { fieldsLeftOut: inPicture.some((c) => c.inArea) };
    } finally {
      if (looks.get(tabId) === options) looks.delete(tabId);
    }
  };
  browser.tabs.onActivated.addListener(onActivated);
  browser.tabs.onDetached.addListener(onDetached);
  let screen: string;
  let after: Awaited<ReturnType<typeof look>>;
  try {
    if (!(await look(true)) || !(await isInFront()) || isOver()) return null;
    screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    // Again, because something can be typed or filled in at any moment.
    after = isOver() ? null : await look(false);
    if (!after || !(await isInFront()) || isOver()) return null;
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
    browser.tabs.onDetached.removeListener(onDetached);
  }
  return { image: await crop(screen, rect, dpr), ...after };
}

// Fields for a card number are often in a frame of their own.
const everyFrame = (tabId: number) => ({ tabId, allFrames: true });

// A frame that is late with everything else is late with this too, and is not waited for.
async function uncover(tabId: number): Promise<void> {
  const shown = browser.scripting.executeScript({ target: everyFrame(tabId), injectImmediately: true, func: () => (globalThis as { __loupeUncover?: () => void }).__loupeUncover?.() });
  await Promise.race([shown.catch(() => {}), new Promise((done) => setTimeout(done, UNCOVER_LIMIT_MS))]);
}

async function crop(screen: string, rect: Asked["rect"], dpr: number): Promise<string | null> {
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
