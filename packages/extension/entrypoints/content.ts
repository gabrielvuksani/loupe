import { addressOf, childrenOf, elementPrompt, holdsPage, isFailure, isInside, isShown, nothingSeen, own, rememberOpeners, seenElement, textOf, type ElementPacket, type Seen } from "@loupe/engine";
import type { AppliedChange, InPage } from "@loupe/engine/in-page";
import { simulate } from "./lib/color-vision";
import { replyWith, type CheckId, type PageNews, type PageState, type Picture, type Preview, type Replies, type Reply, type ToBackground, type ToPage } from "./lib/messages";
import { createOverlay } from "./lib/overlay";
import { popoverHtml, type PopoverState } from "./lib/popover-view";
import { PREVIEW_SAYS, previewOutcome, verdictOn, type PreviewOutcome, type Tried } from "./lib/preview";

const NOTICE_MS = 1600;
// Chrome takes two pictures a second and refuses the next.
const PICTURE_PAUSE_MS = 1100;
const DRAWN_MS = 200;
const CHANGED = "This page has changed since loupe checked it. Check it again.";
const BLOCKED = "This page blocks the mouse and the keyboard here, so these buttons do not work. Use the side panel.";
const NO_PICTURE: Picture = { image: null, why: "failed" };

// One check, the address it was made at, and the elements it found.
interface Check {
  id: CheckId;
  address: string;
  seen: Seen;
}
interface Picked {
  // The id of its first check. It stays the same when a preview checks it again.
  id: string;
  el: Element;
  check: Check;
  // The checks of it before that. The panel shows the last one a moment longer, and its buttons are about that.
  earlier: Check[];
  packet: ElementPacket;
  // What the person typed for it in the panel. Copy takes it along.
  request: string;
  // After a preview: the score before it, and what came of it.
  before?: number;
  outcome?: PreviewOutcome;
  // Why the last button did not do what it says.
  refused?: string;
}
// Fixes that were just tried on the picked element.
interface Attempt {
  before: number | undefined;
  applied: Array<AppliedChange["result"]>;
  tried: Tried[];
}

// Runs in every page: picking an element, the popover, and whatever the panel asks for.
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",
  main() {
    const shared = globalThis as { __loupeLoaded?: boolean; __loupe?: InPage };
    // The panel also loads this script into tabs that were open before loupe was.
    if (shared.__loupeLoaded) return;
    shared.__loupeLoaded = true;

    const page = crypto.getRandomValues(new Uint32Array(2)).join("-");
    let blocked = false;
    const overlay = createOverlay(onPopoverAction, (on) => {
      if (on === blocked) return;
      blocked = on;
      drawPacket();
    });
    const openers = rememberOpeners();
    let inspecting = false;
    let hovered: Element | null = null;
    // The Tab key was pressed, and focus has not moved since.
    let tabbing = false;
    // The last pick that was finished. It stays until another one is, or until the app moves on.
    let picked: Picked | null = null;
    // The one that is being checked, or that could not be. Only the popover is about it.
    let unfinished: Pick<Picked, "el" | "check"> | null = null;
    let scanned: Check | null = null;
    let checksMade = 0;
    // Counts what happened to the finished pick, so a slow answer about how it was before is dropped.
    let turn = 0;
    let picturesAsked = 0;
    let returnFocus: HTMLElement | null = null;
    let previewing = false;
    let connected = false;
    let numbered = false;
    let vision = "";
    // To the panels that know this page.
    const lines = new Set<ReturnType<typeof browser.runtime.connect>>();

    const newCheck = (): Check => ({ id: `${page}-${++checksMade}`, address: addressOf(location.href), seen: nothingSeen() });
    // An app can move to another address and leave this script running.
    const isHere = (check: Check): boolean => check.address === addressOf(location.href);
    function checkFor(id: CheckId): Check {
      const check = [scanned, picked?.check, ...(picked?.earlier ?? [])].find((c) => c?.id === id);
      if (!check || !isHere(check)) throw new Error(CHANGED);
      return check;
    }

    function state(): PageState {
      let pick: PageState["pick"] = null;
      if (picked) {
        const { id, check, packet, before, outcome } = picked;
        pick = { pick: id, check: check.id, packet, ...(before === undefined ? {} : { before }), ...(outcome ? { outcome } : {}) };
      }
      return { type: "page-state", page, url: location.href, inspecting, numbered, vision, pick };
    }
    const tellPanel = (): void => void browser.runtime.sendMessage({ type: "page-news" } satisfies PageNews).catch(() => {}); // no panel is open

    // Ends what waits for an answer when the page goes. Chrome can keep the page, and then that never comes.
    let going = new AbortController();
    async function background<T>(message: ToBackground): Promise<T> {
      const { signal } = going;
      const gone = new Promise<never>((_, fail) => signal.addEventListener("abort", () => fail(new Error("The page was left."))));
      const reply = (await Promise.race([browser.runtime.sendMessage(message), gone])) as Reply<T>;
      if ("error" in reply) throw new Error(reply.error);
      return reply.ok;
    }

    async function checks(): Promise<InPage> {
      if (!shared.__loupe) await background({ type: "load-checks" });
      if (!shared.__loupe) throw new Error("loupe could not load its checks into this page. Reload the page and try again.");
      return shared.__loupe;
    }

    // ---------- picking an element ----------
    function setInspecting(on: boolean): void {
      if (on === inspecting) return;
      inspecting = on;
      // On the window, so before anything the page listens for on its document.
      const wire = on ? window.addEventListener : window.removeEventListener;
      wire.call(window, "mousemove", onMove as EventListener, true);
      wire.call(window, "click", onClick as EventListener, true);
      wire.call(window, "keydown", onKey as EventListener, true);
      wire.call(window, "keyup", onRelease, true);
      wire.call(window, "focusin", onFocus as EventListener, true);
      wire.call(window, "pointerdown", onRelease, true);
      wire.call(window, "blur", onLeave, true);
      tabbing = false;
      overlay.picking(on);
      if (on) void checks().catch(() => {}); // ready by the first click
      else {
        hover(null);
        closePopover();
      }
    }

    function hover(el: Element | null, name = ""): void {
      hovered = el;
      overlay.highlight(el, name);
    }

    // The element under an event, also inside open shadow roots. Null for loupe's own.
    function under(e: Event): Element | null {
      const el = e.composedPath()[0];
      return overlay.owns(e) || !(el instanceof Element) ? null : el;
    }

    function onMove(e: MouseEvent): void {
      const el = under(e);
      if (!el || !e.isTrusted) return;
      hover(el);
      // Hold Shift to measure from the picked element to this one.
      if (picked && e.shiftKey && el !== picked.el) overlay.measure(picked.el, el);
      else overlay.measure(null);
    }

    // A page can make up a click. Only a real one picks something.
    function onClick(e: MouseEvent): void {
      const el = under(e);
      if (!el || !e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      void pick(el);
    }

    // A press of the mouse puts focus on the nearest thing around it that can have it, and a script can
    // put it anywhere, at any time. Only the Tab key says where a person wants to be, for that one press.
    function onFocus(e: FocusEvent): void {
      const el = under(e);
      if (el && e.isTrusted && tabbing) hover(el, nameOf(el));
      tabbing = false;
    }
    function onRelease(): void {
      tabbing = false;
    }
    // Focus went into a frame, to the browser's own buttons or to another window. The key comes up there.
    function onLeave(e: Event): void {
      if (e.target === window) tabbing = false;
    }

    function onKey(e: KeyboardEvent): void {
      if (!e.isTrusted) return;
      tabbing = e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (overlay.isPopoverOpen()) return closePopover();
        setInspecting(false);
        return tellPanel();
      }
      // Buttons in the popover handle their own keys.
      if (overlay.owns(e) || e.altKey || e.ctrlKey || e.metaKey) return;
      const from = hovered ?? (document.activeElement !== document.body ? document.activeElement : null);
      const to = from ? step(from, e.key) : e.key.startsWith("Arrow") ? visible(document.body.children)[0] : undefined;
      if (to) {
        own(to).scrollIntoView({ block: "nearest", inline: "nearest" });
        hover(to, nameOf(to));
      } else if (e.key === "Enter" && from) void pick(from);
      else if (!e.key.startsWith("Arrow")) return;
      e.preventDefault();
      e.stopPropagation();
    }

    // Move through the page's structure: up to the parent, down into the first child, or sideways.
    function step(el: Element, key: string): Element | undefined {
      if (key === "ArrowUp") return el === document.body ? undefined : (own(el).parentElement ?? undefined);
      if (key === "ArrowDown") return visible(childrenOf(el))[0];
      const { parentElement } = own(el);
      const row = visible(parentElement ? childrenOf(parentElement) : []);
      if (key === "ArrowLeft") return row[row.indexOf(el) - 1];
      if (key === "ArrowRight") return row[row.indexOf(el) + 1];
      return undefined;
    }
    const visible = (els: Iterable<Element>): Element[] => [...els].filter((el) => own(el).checkVisibility() && own(el).getBoundingClientRect().width > 0);
    const nameOf = (el: Element): string => `${own(el).localName} ${(own(el).getAttribute("aria-label") ?? textOf(el, 60)).replace(/\s+/g, " ").trim().slice(0, 60)}`;

    async function pick(el: Element): Promise<void> {
      if (!overlay.isPopoverOpen()) returnFocus = document.activeElement as HTMLElement | null;
      overlay.closePopover();
      const check = newCheck();
      const mine = (unfinished = { el, check });
      const isWanted = (): boolean => unfinished === mine;
      const name = shared.__loupe?.describe(el).label ?? own(el).localName;
      const checking = (): void => draw({ checking: name });
      // Before the popover opens, so it does not come and go.
      const picture = await pictureOf(el, isWanted, { meanwhile: checking });
      if (!isWanted()) return;
      checking();
      let packet: ElementPacket;
      try {
        packet = await (await checks()).inspect(el, check.seen);
      } catch (e) {
        if (isWanted()) draw({ checking: name, problem: `This could not be checked. ${reason(e)}` });
        return;
      }
      if (!isWanted()) return;
      unfinished = null;
      turn++;
      picked = { id: check.id, el, check, earlier: [], packet: withPicture(packet, picture), request: "" };
      drawPacket();
      tellPanel();
    }

    // The same pick, after fixes were tried on it. The popover shows it when it is open.
    async function checkAgain({ before, applied, tried }: Attempt): Promise<void> {
      if (!picked) return;
      const { el } = picked;
      const mine = ++turn;
      const picture = await pictureOf(el, () => mine === turn);
      if (mine !== turn) return;
      const check = newCheck();
      const packet = await (await checks()).inspect(el, check.seen);
      if (mine !== turn) return;
      const outcome = applied.length ? previewOutcome(applied, packet, verdictOn(tried, check.seen)) : undefined;
      picked = {
        id: picked.id,
        el,
        check,
        earlier: [...picked.earlier, picked.check],
        packet: withPicture(packet, picture),
        request: picked.request,
        // A higher score means nothing when the check could not decide.
        ...(before === undefined || outcome === "not checked" ? {} : { before }),
        ...(outcome ? { outcome } : {}),
      };
      drawPacket();
      if (outcome) overlay.announce(PREVIEW_SAYS[outcome]);
      tellPanel();
    }

    const withPicture = (packet: ElementPacket, picture: Picture): ElementPacket =>
      picture.image === null ? { ...packet, noPicture: picture.why } : { ...packet, screenshot: picture.image };
    const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

    // A pick goes on without a picture when there is none to be had.
    async function pictureOf(el: Element, wanted: () => boolean, { meanwhile = (): void => {}, byPerson = false } = {}): Promise<Picture> {
      let picture = await takePicture(el, wanted, byPerson);
      if (picture === "refused" && wanted()) {
        meanwhile();
        await new Promise((r) => setTimeout(r, PICTURE_PAUSE_MS));
        if (wanted()) picture = await takePicture(el, wanted, byPerson);
      }
      return picture === "refused" ? NO_PICTURE : picture;
    }

    async function takePicture(el: Element, wanted: () => boolean, byPerson: boolean): Promise<Picture | "refused"> {
      hideOwn(true);
      try {
        await drawn();
        // Zoomed in with two fingers, the picture would be of another part of the page.
        if (!wanted() || window.visualViewport?.scale !== 1) return NO_PICTURE;
        const { left, top, width, height } = own(el).getBoundingClientRect();
        return await background<Picture>({ type: "picture", rect: { left, top, width, height }, view: { width: window.innerWidth, height: window.innerHeight }, dpr: window.devicePixelRatio, byPerson });
      } catch (e) {
        return /MAX_CAPTURE_VISIBLE_TAB/.test(reason(e)) ? "refused" : NO_PICTURE;
      } finally {
        hideOwn(false);
      }
    }

    // What loupe itself draws on the page is not in a picture, and neither are the colors of its preview.
    function hideOwn(on: boolean): void {
      overlay.unseen(on);
      picturesAsked += on ? 1 : -1;
      if (vision) simulate(picturesAsked ? "" : vision);
    }
    // Two frames later it is. A page in the background draws none.
    const drawn = (): Promise<void> =>
      new Promise((done) => {
        setTimeout(done, DRAWN_MS);
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      });

    function draw(popover: PopoverState): void {
      const about = unfinished ?? picked;
      if (about) overlay.openPopover(about.el, "packet" in popover ? (popover.packet.label ?? popover.packet.tag) : "checking", popoverHtml(popover, connected));
    }
    // Brings the popover up to date. It never opens one that is closed, or one that is about another pick by now.
    function drawPacket(): void {
      if (unfinished || !picked || !overlay.isPopoverOpen()) return;
      const said = blocked ? BLOCKED : (picked.refused ?? (picked.outcome && PREVIEW_SAYS[picked.outcome]));
      draw({ ...picked, ...(said ? { said } : {}) });
    }

    // A pick that is still being checked is called off with it. The one before stays picked.
    function closePopover(): void {
      unfinished = null;
      const wasOpen = overlay.isPopoverOpen();
      overlay.closePopover();
      overlay.measure(null);
      if (wasOpen && returnFocus) own(returnFocus).focus({ preventScroll: true });
    }

    // What was picked is on a page that is no longer there. Chrome tells the panel.
    function letGo(): void {
      turn++;
      picked = null;
      closePopover();
    }
    // The app moved on.
    navigation.addEventListener("currententrychange", () => {
      const last = unfinished ?? picked;
      if (last && !isHere(last.check)) letGo();
    });
    // Another page took the place of this one. Chrome can keep it as it is, for the Back button, and then it has to be
    // as after a reload: everything ends that a person or the panel had started. Nobody tells a page that is kept that
    // its lines are cut. A page can make up this event, and then nothing has gone.
    window.addEventListener("pagehide", (e) => {
      if (!e.isTrusted) return;
      going.abort();
      going = new AbortController();
      lines.clear();
      setInspecting(false);
      letGo();
      overlay.numbers([]);
      numbered = false;
      vision = "";
      simulate("");
    });

    // ---------- the popover's buttons ----------
    function onPopoverAction(action: string, button: HTMLElement): void {
      if (action === "close") return closePopover();
      if (unfinished || !picked) return;
      const { id, packet, request } = picked;
      if (action === "copy") {
        try {
          void copy(elementPrompt(packet, request)).then((ok) => flash(button, ok ? "Copied" : "Could not copy"));
        } catch (e) {
          refuse(e);
        }
      }
      // Holding Enter presses a button over and over.
      if (action !== "preview" || previewing) return;
      previewing = true;
      void previewAll(packet)
        .catch((e: unknown) => {
          if (picked?.id === id) refuse(e);
        })
        .finally(() => (previewing = false));
    }

    // Says in the popover why a button did not do what it says.
    function refuse(e: unknown): void {
      if (!picked) return;
      picked.refused = reason(e);
      drawPacket();
      overlay.announce(picked.refused);
    }

    async function copy(text: string): Promise<boolean> {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return overlay.copyWithSelection(text); // no clipboard on plain http pages
      }
    }

    function flash(button: HTMLElement, text: string): void {
      const label = button.textContent;
      button.textContent = text;
      overlay.announce(text);
      window.setTimeout(() => (button.textContent = label), NOTICE_MS);
    }

    // Try every fix for the picked element, then run the same check on it again.
    async function previewAll(packet: ElementPacket): Promise<void> {
      if (!picked) return;
      const mine = turn;
      const { seen } = checkFor(picked.check.id);
      if (!own(picked.el).isConnected) throw new Error(PREVIEW_SAYS["not found"]);
      const fixes = packet.findings.filter((f) => isFailure(f) && f.fix).map((f) => ({ ...f, changes: f.fix!.changes }));
      const tried = await tryFixes(fixes, seen);
      if (mine === turn) await checkAgain({ before: packet.score ?? undefined, ...tried });
    }

    async function tryFixes(fixes: ReadonlyArray<Omit<Preview, "check">>, seen: Seen): Promise<Pick<Attempt, "applied" | "tried">> {
      const tried = fixes.map((f) => ({ ruleId: f.ruleId, el: seenElement(seen, f.selector) }));
      const changes = fixes.flatMap((f) => f.changes.map((c) => ({ selector: f.selector, property: c.property, to: c.to })));
      return { tried, applied: (await checks()).apply(changes, seen).map((r) => r.result) };
    }

    // ---------- what the panel asks for ----------
    async function preview(fix: Preview): Promise<Replies["preview"]> {
      const { seen } = checkFor(fix.check);
      const el = seenElement(seen, fix.selector);
      if (!el) return { outcome: "not found" };
      const { applied, tried } = await tryFixes([fix], seen);
      const after = nothingSeen();
      const outcome = previewOutcome(applied, await (await checks()).inspect(el, after), verdictOn(tried, after));
      checkFor(fix.check); // the change can have made the app move on
      if (picked && isInside(el, picked.el)) await checkAgain({ before: outcome === "not checked" ? undefined : (picked.packet.score ?? undefined), applied: [], tried: [] });
      return { outcome };
    }

    // One picture of that pick, as the screen shows it, for the panel to keep. The page has nothing to take back.
    async function pictureFor(pick: string): Promise<Replies["add-picture"]> {
      if (picked?.id !== pick) throw new Error(CHANGED);
      const mine = turn;
      const picture = await pictureOf(picked.el, () => mine === turn, { byPerson: true });
      if (mine !== turn) return { image: null };
      if (picture.image === null) throw new Error("The picture could not be taken. Make sure the element is in view on the page, and try again.");
      return picture;
    }

    async function locate(selector: string, check?: CheckId): Promise<Replies["locate"]> {
      const el = check === undefined ? (await checks()).find(selector) : seenElement(checkFor(check).seen, selector);
      if (!el) return { found: "gone" };
      if (!isShown(el)) return { found: "hidden" };
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      own(el).scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      await new Promise((r) => setTimeout(r, calm ? 50 : 400));
      if (check !== undefined) checkFor(check); // the app can have moved on meanwhile
      overlay.mark([el], NOTICE_MS);
      return { found: "shown" };
    }

    async function scan(): Promise<Replies["scan"]> {
      overlay.scanning(true);
      try {
        for (let again = false; ; again = true) {
          const check = newCheck();
          const url = location.href;
          const { address, ...audit } = await (await checks()).audit(undefined, check.seen);
          // When the app moved on halfway, this is some of both pages. Once more, unless it never stays.
          if (!isHere(check) && !again) continue;
          scanned = check;
          return { audit, url, address, check: check.id };
        }
      } finally {
        overlay.scanning(false);
      }
    }

    async function toggleFocusOrder(): Promise<Replies["focus-order"]> {
      const { stops, unsure } = numbered ? { stops: [], unsure: [] } : (await checks()).tabOrder(openers);
      overlay.numbers(stops);
      numbered = !numbered;
      return { ...state(), frames: stops.some(({ el }) => holdsPage(el)), unsure };
    }

    async function answer(message: ToPage): Promise<unknown> {
      switch (message.type) {
        case "sync":
          connected = message.connected;
          if (picked?.id === message.pick && picked.request !== message.request) {
            picked.request = message.request;
            delete picked.refused;
          }
          drawPacket();
          return state();
        case "inspect":
          setInspecting(message.on);
          return state();
        case "scan":
          return scan();
        case "locate":
          return locate(message.selector, message.check);
        case "preview":
          return preview(message);
        case "overflow": {
          const { overflowing, pastTheEdge } = await checks();
          const els = overflowing();
          overlay.mark(els, 6000);
          return { scrolls: pastTheEdge() > 0, count: els.length } satisfies Replies["overflow"];
        }
        case "focus-order":
          return toggleFocusOrder();
        case "vision":
          vision = message.cvd;
          if (!picturesAsked) simulate(vision);
          return state();
        case "add-picture":
          return pictureFor(message.pick);
      }
    }

    browser.runtime.onMessage.addListener((message: ToPage | { type: "toggle-inspect" }, _sender, reply) => {
      if (message.type === "toggle-inspect") {
        setInspecting(!inspecting);
        tellPanel();
        return undefined;
      }
      return replyWith(answer(message), reply);
    });

    // Every panel that knows this page holds a line open. When the last one closes, stop picking, so the page is
    // never left stuck.
    browser.runtime.onConnect.addListener((line) => {
      if (line.name !== "loupe-panel") return;
      lines.add(line);
      line.onDisconnect.addListener(() => {
        if (lines.delete(line) && !lines.size) setInspecting(false);
      });
    });

    tellPanel();
  },
});
