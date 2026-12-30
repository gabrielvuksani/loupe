import { areSame, meet, showsAny, without, type Area } from "./lib/area";
import type { Cover, CoverOptions, PageCover } from "./lib/cover";
import { boxInCrop, cropRect, isOfWindow } from "./lib/crop";
import { replyWith, type Picture, type ToBackground } from "./lib/messages";

const PICTURE_MARGIN = 6;
// Where a filled field is. Not a color of either theme, so nobody takes it for a part of the page.
const GRAY = "#8a8f98";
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
  const isIn = (box: Area): boolean => meet(box, around(0)) !== null;
  const around = (room: number): CoverOptions["area"] => ({ left: rect.left - room, top: rect.top - room, right: rect.left + rect.width + room, bottom: rect.top + rect.height + room });
  // The picture is of whatever is in front in the window. While it is taken, another tab can come to the
  // front, also for a moment, and this one can be dragged out.
  let moved = false;
  const onActivated = (now: { tabId: number; windowId: number }): void => void (moved ||= now.windowId === windowId && now.tabId !== tabId);
  const onDetached = (id: number): void => void (moved ||= id === tabId);
  const isInFront = async (): Promise<boolean> => (await browser.tabs.query({ active: true, windowId }))[0]?.id === tabId && !moved;
  // Null when the page itself said no, or nothing, or when nothing would be left to see. A frame that cannot say
  // counts as one with something typed in it. One without any answer has gone, or is loading another page, as
  // advertising often does.
  const look = async (hide: boolean): Promise<Pick<PageCover, "view"> & { gray: Area[]; fieldsLeftOut: boolean } | null> => {
    const options: CoverOptions = { hide, until, grace: UNCOVER_LIMIT_MS, picked: around(0), area: around(PICTURE_MARGIN) };
    looks.set(tabId, options);
    try {
      // Now, and not when a frame has loaded: some never do.
      // Fields for a card number are often in a frame of their own.
      const frames = await browser.scripting.executeScript({ target: { tabId, allFrames: true }, injectImmediately: true, files: ["/cover.js"] });
      const covers = frames.map((f) => ({ isPage: f.frameId === 0, cover: f.result as Cover | false | null | undefined }));
      const page = covers.find((c) => c.isPage)?.cover;
      if (!page || !page.isTop) return null;
      // Nobody can say from out here which of the frames it is in.
      const inFrames = covers.some(({ isPage, cover }) => !isPage && (cover === false || cover?.leftOut)) ? page.frames : [];
      return page.rest.some((part) => showsAny(without(part, inFrames))) ? { view: page.view, gray: [...page.fields, ...inFrames], fieldsLeftOut: page.leftOut || inFrames.some(isIn) } : null;
    } finally {
      if (looks.get(tabId) === options) looks.delete(tabId);
    }
  };
  browser.tabs.onActivated.addListener(onActivated);
  browser.tabs.onDetached.addListener(onDetached);
  let screen: string;
  let after: Awaited<ReturnType<typeof look>>;
  try {
    const before = await look(true);
    if (!before || !(await isInFront()) || isOver()) return null;
    screen = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
    // Again, because something can be typed, filled in or moved at any moment.
    after = isOver() ? null : await look(false);
    if (!after || !areSame(before.gray, after.gray) || !(await isInFront()) || isOver()) return null;
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
    browser.tabs.onDetached.removeListener(onDetached);
  }
  // Gray only around the element would look like a border of its own. Then the picture ends where it does.
  const room = after.gray.length && !after.gray.some(isIn) ? 0 : PICTURE_MARGIN;
  const image = await createImageBitmap(await (await fetch(screen)).blob());
  return isOfWindow(image, after.view, dpr) ? { image: await crop(image, rect, dpr, room, after.gray), fieldsLeftOut: after.fieldsLeftOut } : null;
}

// A page that is late with everything else is late with this too, and is not waited for.
async function uncover(tabId: number): Promise<void> {
  const shown = browser.scripting.executeScript({ target: { tabId }, injectImmediately: true, func: () => (globalThis as { __loupeUncover?: () => void }).__loupeUncover?.() });
  await Promise.race([shown.catch(() => {}), new Promise((done) => setTimeout(done, UNCOVER_LIMIT_MS))]);
}

async function crop(image: ImageBitmap, rect: Asked["rect"], dpr: number, room: number, gray: readonly Area[]): Promise<string | null> {
  const part = cropRect(rect, dpr, image, room);
  const { sx, sy, sw, sh } = part;
  if (sw < 1 || sh < 1) return null;
  const canvas = new OffscreenCanvas(sw, sh);
  const pen = canvas.getContext("2d")!;
  pen.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  pen.fillStyle = GRAY;
  for (const box of gray) {
    const { left, top, width, height } = boxInCrop(box, dpr, part);
    pen.fillRect(left, top, width, height);
  }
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
