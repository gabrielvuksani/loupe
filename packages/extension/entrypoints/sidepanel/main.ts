import { addressOf, elementPrompt, isFailure, pagePrompt, RequestTooLong, type ElementPacket, type Finding } from "@loupe/engine";
import { AnswerError, createBridgeClient, type BridgeState } from "../lib/bridge-client";
import { count, renderInto } from "../lib/html";
import { pageOf, type CheckId, type PageNews, type PageState, type Replies, type Reply, type ToPage } from "../lib/messages";
import { jobHtml, resultParts, type Job, type ResponsiveReport, type Result } from "../lib/panel-view";
import { PREVIEW_SAYS, type PreviewOutcome } from "../lib/preview";

const TYPING_PAUSE_MS = 300;
// Most pictures are there sooner, and then a word about waiting would only flash.
const PICTURE_WORD_MS = 500;
const LOAD_LIMIT_MS = 20_000;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const folder = $<HTMLInputElement>("folder");
const token = $<HTMLInputElement>("token");
const request = $<HTMLTextAreaElement>("request");
const title = $("results-title");

// ---------- what the panel knows ----------
type Picked = Extract<Result, { kind: "element" }>;
// What was found belongs to the tab it was found in, to one load of its page, and to one address.
interface Tab {
  page?: string;
  // Held open to that page. Chrome cuts it when the page goes.
  line?: ReturnType<typeof browser.tabs.connect>;
  address?: string;
  inspecting: boolean;
  numbered: boolean;
  vision: string;
  // The last pick on this page. The panel may be showing something else.
  picked: Picked | null;
  // The id of the last pick the page has told of, also when it is gone. Another one was made just now.
  lastPick?: string;
  result: Result;
  // What the person wants done, by what it is for. Results come and go while a request stays.
  requests: Map<string, string>;
  // Counts checks, so a slow answer to an earlier one is dropped.
  turn: number;
  // Counts the pages it has been on. An answer that was on its way when it moved on is about the one before.
  moves: number;
}
const tabs = new Map<number, Tab>();
const jobs = new Map<string, Job>();
let windowId = -1;
let tabId = -1;
let connected = false;
let agent = "Claude Code";
let link: BridgeState = "off";
// The last element picked in this window and what to do with it, for agents that ask. It lasts until
// its page goes away.
let shared: { tab: number; picked: Picked } | null = null;
const isShared = (result: Result): boolean => connected && shared?.picked === result;
// What an agent gets of it: what the page has found, with the picture that the person added.
function forAgent({ packet, added }: Picked): ElementPacket {
  if (!added) return packet;
  const { noPicture: _why, ...rest } = packet;
  return { ...rest, screenshot: added };
}

const freshTab = (): Tab => ({ inspecting: false, numbered: false, vision: "", picked: null, result: { kind: "empty" }, requests: new Map(), turn: 0, moves: 0 });
function tabFor(id: number): Tab {
  if (!tabs.has(id)) tabs.set(id, freshTab());
  return tabs.get(id)!;
}

type OfPage = Extract<Result, { kind: "page" }>;
// What a request is for: one pick, or one load of a page at one address. A preview checks the same pick
// again, so its request stays. A new pick starts without one, also of the same element.
const subjectOf = (result: Picked | OfPage): string => (result.kind === "element" ? result.pick : `${pageOf(result.check)} ${addressOf(result.url)}`);
const takesRequest = (result: Result): result is Picked | OfPage => result.kind === "element" || result.kind === "page";
const requestFor = (id: number, result: Result | null): string => (result && takesRequest(result) && tabFor(id).requests.get(subjectOf(result))) || "";

// ---------- drawing ----------
function render(): void {
  const tab = tabFor(tabId);
  $("standalone-note").hidden = connected;
  $("connected-note").hidden = !connected;
  $("send-note").textContent = agent;
  $("jobs").hidden = !connected;
  $("connected-settings").hidden = !connected;
  $("responsive").hidden = !connected;
  $("offline").hidden = link !== "lost";
  const connection = $("connection");
  const words = { off: "", connecting: "Connecting", connected: "Connected", lost: "Not connected" }[link];
  if (connection.textContent !== words) connection.textContent = words;
  connection.className = link;
  $("inspect").textContent = tab.inspecting ? "Stop inspecting" : "Inspect element";
  $("inspect").classList.toggle("on", tab.inspecting);
  $("inspect-help").hidden = !tab.inspecting;
  $("focus-order").setAttribute("aria-pressed", String(tab.numbered));
  $<HTMLSelectElement>("vision").value = tab.vision;
  const parts = resultParts(tab.result, { connected, agent, isShared: isShared(tab.result) });
  renderInto($("summary"), parts.summary);
  $("request-box").hidden = !parts.action;
  const wanted = requestFor(tabId, tab.result);
  if (request.value !== wanted) request.value = wanted;
  renderInto($("action"), parts.action, title);
  renderInto($("findings"), parts.findings, title);
}

// The one place where the panel comes to show something else. An added picture is out of sight then.
function show(tab: Tab, result: Result): void {
  if (tab.result.kind === "element" && tab.result !== result) setPicture(tab.result, null);
  tab.result = result;
}

// The one place where an added picture comes and goes. Only the panel has it, so no page has to be asked.
function setPicture(picked: Picked, image: string | null): void {
  if (image) picked.added = image;
  else if (picked.added) delete picked.added;
  else return;
  if (!isShared(picked) || link !== "connected") return;
  const { screenshot, noPicture } = forAgent(picked);
  void bridge.ask({ type: "picture", picture: { screenshot, noPicture } }).catch(() => {}); // sent again on reconnect
}

// On a narrow panel the results can start below what is on screen. Bring them up when they change.
function showResults(): void {
  const { top } = title.getBoundingClientRect();
  if (top < 0 || top > window.innerHeight / 2) title.scrollIntoView({ block: "start" });
}

function renderJobs(): void {
  renderInto($("jobs"), [...jobs.values()].map(jobHtml).join(""), title);
  for (const pre of $("jobs").querySelectorAll<HTMLElement>("[data-log]")) {
    pre.textContent = jobs.get(pre.dataset["log"]!)?.log || "Nothing yet.";
    pre.scrollTop = pre.scrollHeight;
  }
}

// One line at the bottom that screen readers read out. It is about the tab on screen, or about an agent at
// work, and stays until something else happens there.
let isAboutTab = true;
// Counts what happened in the tab on screen. An answer that comes after something newer is not said.
let happened = 0;
function say(text: string): void {
  happened++;
  isAboutTab = true;
  $("status").textContent = text;
}
function sayOfAgent(text: string): void {
  isAboutTab = false;
  $("status").textContent = text;
}
function clearLine(): void {
  if (isAboutTab) $("status").textContent = "";
}
// What was said about a page goes with it. A check that is under way is for the next one.
function pageGone(id: number): void {
  if (id === tabId && tabFor(id).result.kind !== "loading") clearLine();
}
// For something that takes a moment to answer.
function sayUnlessNews(): (text: string) => void {
  const mine = ++happened;
  return (text) => {
    if (mine === happened) say(text);
  };
}

function fieldError(id: "folder" | "request", text: string): void {
  const field = $(id);
  const error = $(`${id}-error`);
  error.textContent = text;
  error.hidden = !text;
  if (!text) return field.removeAttribute("aria-invalid");
  field.setAttribute("aria-invalid", "true");
  field.focus();
}

// ---------- talking to the page ----------
class Unreachable extends Error {}

async function ask<M extends ToPage>(id: number, message: M): Promise<Replies[M["type"]]> {
  const asked = askedNow(id);
  let reply: Reply<Replies[M["type"]]>;
  try {
    reply = await browser.tabs.sendMessage(id, message);
  } catch {
    // The page is still loading, or was open before loupe was, or is one loupe cannot reach.
    let timer: ReturnType<typeof setTimeout>;
    const tooLong = new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new Error("This page is still loading. Try again when it has finished.")), LOAD_LIMIT_MS);
    });
    // Chrome adds the script once the page's own HTML has arrived.
    const added = browser.scripting.executeScript({ target: { tabId: id }, files: ["/content-scripts/content.js"] }).catch(() => {
      throw new Unreachable();
    });
    await Promise.race([added, tooLong]).finally(() => clearTimeout(timer));
    reply = await browser.tabs.sendMessage(id, message).catch(() => {
      throw new Unreachable();
    });
  }
  if ("error" in reply) throw new Error(reply.error);
  if ("type" in reply.ok) takeState(id, asked, reply.ok);
  return reply.ok;
}

// The tab a page is asked in, and how often that has moved on by then.
interface Asked {
  tab: Tab;
  moves: number;
}
const askedNow = (id: number): Asked => ({ tab: tabFor(id), moves: tabFor(id).moves });

// Whatever a page answers about what it is doing comes in here. When the tab has moved on since it was asked, the
// answer is about the page before. Then the page is only asked again: what the person wanted is already switched on
// or off. A tab that is closed has nothing to say any more.
function takeState(id: number, { tab, moves }: Asked, state: PageState): void {
  if (tabs.get(id) !== tab) return;
  if (tab.moves === moves) onPageState(id, state);
  else void syncPage(id);
}

function problem(title: string, e: unknown): Result {
  return e instanceof Unreachable
    ? { kind: "problem", title: "loupe can't check this page", detail: "It works on normal websites, not on Chrome's own pages or the Chrome Web Store. Open the site you want to check and try again." }
    : { kind: "problem", title, detail: e instanceof Error ? e.message : String(e) };
}

// Run one check in the current tab. It always ends in a result or a reason. `finish` gets the result and
// the one before it, takes over what still belongs to it, and says what to tell the person.
async function check(loading: string, failed: string, work: (id: number, tab: Tab) => Promise<Result>, finish: (now: Result, last: Result) => string): Promise<void> {
  const [id, tab] = [tabId, tabFor(tabId)];
  const turn = ++tab.turn;
  const last = tab.result;
  show(tab, { kind: "loading", text: loading });
  clearErrors();
  render();
  showResults();
  say(loading);
  const result = await work(id, tab).catch((e: unknown) => problem(failed, e));
  if (turn !== tab.turn || tabs.get(id) !== tab) return;
  const words = finish(result, last);
  show(tab, result);
  if ("url" in result && tab.address !== undefined && addressOf(result.url) !== tab.address) result.earlier = true;
  if (id !== tabId) return;
  render();
  say(result.kind === "problem" ? result.title : words);
}

// The same load of a page at the same address. Only then does the score before a preview belong to this
// check, and what came of that preview.
const isSamePage = (last: Result, next: OfPage): last is OfPage => last.kind === "page" && subjectOf(last) === subjectOf(next);

// `outcome` is what came of a preview, when this is the check after one.
function scan(outcome?: PreviewOutcome): Promise<void> {
  return check(
    "Checking the page",
    "The page could not be checked",
    async (id) => {
      return { kind: "page", ...(await ask(id, { type: "scan" })) };
    },
    (now, last) => {
      if (now.kind !== "page") return "";
      const checked = now.audit.score === null ? "loupe could not check this page." : `Checked ${count(now.audit.checked, "element")}. ${count(now.audit.findings.filter(isFailure).length, "problem")}.`;
      if (!outcome || !isSamePage(last, now)) return checked;
      // A higher score means nothing when the check could not decide.
      if (outcome !== "not checked" && last.audit.score !== null) now.before = last.audit.score;
      return PREVIEW_SAYS[outcome];
    },
  );
}

function checkResponsive(): Promise<void> {
  return check(
    "Opening the page in loupe's own browser, signed out, in several sizes and themes. This can take a minute.",
    "The page could not be checked in other sizes",
    async (id) => {
      const { url = "" } = await browser.tabs.get(id);
      if (!/^https?:/i.test(url)) throw new Unreachable();
      return { kind: "responsive", url, report: (await bridge.ask({ type: "responsive", url }))["report"] as ResponsiveReport };
    },
    () => "Checked sizes and themes.",
  );
}

// Something small a page does at once. Problems go to the status line.
async function quick<M extends ToPage>(message: M, then: (reply: Replies[M["type"]]) => string | null): Promise<void> {
  const id = tabId;
  const { address } = tabFor(id);
  const tell = sayUnlessNews();
  const pressed = happened;
  try {
    const words = then(await ask(id, message));
    if (words !== null) tell(words);
  } catch (e) {
    // When the app has moved on, Chrome can say so later than the page did.
    const { url } = await browser.tabs.get(id).catch(() => ({ url: undefined }));
    if (url !== undefined) movedTo(id, url);
    if (id === tabId) render();
    // An answer that the page has changed is about the new address, so the move does not make it a late one.
    if (id === tabId && happened === pressed + 1 && tabFor(id).address !== address) happened = pressed;
    const p = problem("That did not work", e);
    if (p.kind === "problem") tell(e instanceof Unreachable ? `${p.title}. ${p.detail}` : p.detail);
  }
}

// ---------- the page says what it is doing ----------
function onPageState(id: number, state: PageState): void {
  const tab = tabFor(id);
  const isKnown = tab.page === state.page;
  // A page that could not be checked had no loupe in it. This is another one, or that one at last.
  if ((tab.page !== undefined && tab.page !== state.page) || (tab.page === undefined && tab.result.kind === "problem")) startOver(id, tab);
  else if (tab.page === undefined) pageGone(id);
  movedTo(id, state.url);
  Object.assign(tab, { page: state.page, inspecting: state.inspecting, numbered: state.numbered, vision: state.vision });
  if (!tab.line) holdLine(id, tab);
  const { pick } = state;
  // Not seen before, on a load of the page that the panel already knew.
  const isNew = isKnown && pick !== null && pick.pick !== tab.lastPick;
  if (pick) tab.lastPick = pick.pick;
  const news = pick !== null && pick.check !== tab.picked?.check;
  // A preview in the page's list checks the pick again too. The list stays then.
  const takesOver = news && (isNew || pick.outcome !== undefined || tab.result.kind === "empty" || tab.result.kind === "element");
  if (news) {
    const picked: Picked = { kind: "element", url: state.url, ...pick };
    tab.picked = picked;
    if (takesOver) {
      tab.turn++;
      show(tab, picked);
    }
    // Only a pick made just now takes over from another one.
    if (isNew || !shared || shared.tab === id) {
      shared = { tab: id, picked };
      publish({ again: !isNew });
    }
  }
  if (id !== tabId) return;
  render();
  if (!takesOver) return;
  clearErrors();
  showResults();
  if (isNew) say(`Picked ${pick.packet.label ?? pick.packet.tag}.`);
  else if (pick.outcome) say(PREVIEW_SAYS[pick.outcome]);
  void sync(); // so Copy in the page has the request too
}

// Another load of a page takes what was found with it. A check that is under way is for the new one.
function startOver(id: number, tab: Tab): void {
  Object.assign(tab, freshTab(), { page: undefined, line: undefined, address: undefined, lastPick: undefined, turn: tab.turn, moves: tab.moves + 1, ...(tab.result.kind === "loading" ? { result: tab.result } : {}) });
  forget(id);
  pageGone(id);
  if (id === tabId) happened++;
}

// An app can move to another address without loading a page. What was found before stays readable,
// marked as from an earlier page.
function movedTo(id: number, url: string): void {
  const tab = tabFor(id);
  const address = addressOf(url);
  if (tab.address === address) return;
  if (tab.address !== undefined) {
    tab.moves++;
    if ("url" in tab.result) tab.result.earlier = true;
    tab.picked = null;
    forget(id);
    pageGone(id);
    if (id === tabId) happened++;
  }
  tab.address = address;
}

// Chrome cuts this line whenever the page goes: reloaded onto an error page, crashed, put to sleep, or kept for the
// Back button. Nothing else says so in all of these. While it is open the page may keep picking, and closing the
// panel cuts it too.
function holdLine(id: number, tab: Tab): void {
  const line = browser.tabs.connect(id, { name: "loupe-panel" });
  tab.line = line;
  line.onDisconnect.addListener(() => {
    void browser.runtime.lastError; // why it was cut, or Chrome counts it as an error nobody looked at
    // The tab is closed or in another window, or this was the line to a page before the one that is known now.
    if (tabs.get(id) !== tab || tab.line !== line) return;
    startOver(id, tab);
    if (id === tabId) render();
  });
}

// Bring the panel in line with the tab on screen, and tell its page the settings.
async function sync(): Promise<void> {
  const [active] = await browser.tabs.query({ active: true, windowId });
  if (active?.id === undefined) return;
  const id = active.id;
  if (id !== tabId) {
    clearLine();
    tabId = id;
    happened++;
    clearErrors();
    render();
  }
  await syncPage(id);
}
async function syncPage(id: number): Promise<void> {
  const asked = askedNow(id);
  const { tab } = asked;
  try {
    const wanted = requestFor(id, tab.picked);
    const reply = (await browser.tabs.sendMessage(id, { type: "sync", connected, pick: tab.picked?.pick ?? null, request: wanted } satisfies ToPage)) as Reply<PageState>;
    if ("ok" in reply) takeState(id, asked, reply.ok);
  } catch {
    // No loupe in this page yet. If one was there before, Chrome cuts the line to it.
  }
}

// ---------- talking to loupe on this computer ----------
const bridge = createBridgeClient({
  onState(state) {
    link = state;
    if (state === "connected") publish({ again: true });
    render();
  },
  onMessage(message) {
    if (message["type"] === "jobs") {
      const running = message["running"] as Array<{ agent: string; folder: string }>;
      for (const job of jobs.values()) {
        if (job.phase === "running" && !running.some((r) => r.folder === job.folder)) Object.assign(job, { phase: "ended", end: "unknown" });
      }
      for (const r of running) if (jobs.get(r.folder)?.phase !== "running") jobs.set(r.folder, { ...r, phase: "running", log: "" });
      return renderJobs();
    }
    if (message["type"] !== "job") return;
    const event = message as unknown as Omit<Job, "phase" | "log"> & { phase: "started" | "output" | "ended"; chunk?: string };
    if (event.phase === "output") {
      const job = jobs.get(event.folder);
      if (!job) return;
      job.log += event.chunk;
      const pre = $("jobs").querySelector<HTMLElement>(`[data-log="${CSS.escape(event.folder)}"]`);
      if (!pre) return;
      const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
      pre.textContent = job.log;
      if (atEnd) pre.scrollTop = pre.scrollHeight;
      return;
    }
    const log = event.phase === "started" ? "" : (jobs.get(event.folder)?.log ?? "");
    const { agent: who, folder: where, end, message: why, files } = event;
    const job: Job = { agent: who, folder: where, log, phase: event.phase === "started" ? "running" : "ended", ...(end ? { end } : {}), ...(why ? { message: why } : {}), ...(files === undefined ? {} : { files }) };
    jobs.set(where, job);
    $("send-error").textContent = "";
    renderJobs();
    sayOfAgent(event.phase === "started" ? `${who} is working.` : `${who} ${end === "finished" ? "finished" : end === "stopped" ? "was stopped" : "did not finish"}.`);
  },
});

// The page this was picked on has gone, so take it back.
function forget(id: number): void {
  if (shared?.tab !== id) return;
  shared = null;
  publish();
}
// `again` is for a pick that was there before: loupe keeps what another panel may have shared since.
function publish({ again = false } = {}): void {
  if (link !== "connected" || (again && !shared)) return;
  void bridge.ask({ type: "select", packet: shared && forAgent(shared.picked), request: shared ? requestFor(shared.tab, shared.picked) : undefined, again }).catch(() => {}); // sent again on reconnect
}

function clearErrors(): void {
  $("send-error").textContent = "";
  fieldError("folder", "");
  fieldError("request", "");
}

async function sendToAgent(result: Result): Promise<void> {
  clearErrors();
  const wanted = requestFor(tabId, result);
  const nothingToFix = result.kind === "element" && !result.packet.findings.some(isFailure);
  if (nothingToFix && !wanted.trim()) return fieldError("request", "loupe found no problems here, so say what you want changed.");
  if (!folder.value.trim()) return fieldError("folder", "Enter the project folder first.");
  const what = result.kind === "element" ? { packet: result.packet } : result.kind === "page" ? { page: aboutPage(result) } : {};
  try {
    await bridge.ask({ type: "send", agent, folder: folder.value, request: wanted, ...what });
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (e instanceof AnswerError && (e.field === "folder" || e.field === "request")) fieldError(e.field, text);
    else $("send-error").textContent = text;
  }
}

const aboutPage = ({ address, audit }: Extract<Result, { kind: "page" }>) => ({ url: address, score: audit.score, notChecked: audit.notChecked, findings: audit.findings.filter(isFailure) });

async function copy(result: Result): Promise<void> {
  clearErrors();
  const tell = sayUnlessNews();
  const wanted = requestFor(tabId, result);
  let text = "";
  try {
    if (result.kind === "element") text = elementPrompt(result.packet, wanted);
    if (result.kind === "page") text = pagePrompt(result.audit.findings.filter(isFailure), wanted, aboutPage(result));
  } catch (e) {
    if (e instanceof RequestTooLong) return fieldError("request", e.message);
    throw e;
  }
  await navigator.clipboard.writeText(text).then(
    () => tell("Copied. Paste it into your agent."),
    () => tell("Chrome did not allow copying. Click in this panel and try again."),
  );
}

async function preview(result: Extract<Result, { check: CheckId }>, { selector, ruleId, fix }: Finding): Promise<void> {
  const [id, tab] = [tabId, tabFor(tabId)];
  const { address } = tab;
  let outcome: PreviewOutcome | undefined;
  await quick({ type: "preview", check: result.check, selector, ruleId, changes: fix!.changes }, (r) => (tab.address === address ? PREVIEW_SAYS[(outcome = r.outcome)] : null));
  // The same check of the whole page, so nothing else that is wrong drops off the list.
  if (result.kind === "page" && outcome && outcome !== "not found" && id === tabId && tab.result === result) await scan(outcome);
}

async function addPicture(picked: Picked): Promise<void> {
  if (picked.isAdding) return;
  const tab = tabFor(tabId);
  picked.isAdding = true;
  const slow = setTimeout(render, PICTURE_WORD_MS);
  await quick({ type: "add-picture", pick: picked.pick }, ({ image }) => {
    // When the panel shows something else by now, or the app has moved on, nobody would see it.
    if (!image || tab.result !== picked || picked.earlier) return null;
    setPicture(picked, image);
    return isShared(picked) ? "Picture added. An agent that asks gets it." : "Picture added. Only you see it.";
  });
  clearTimeout(slow);
  picked.isAdding = false;
  render();
}

// ---------- buttons and fields ----------
// What a button does was decided when it was drawn, together with its label.
document.addEventListener("click", (e) => {
  const button = (e.target as Element).closest<HTMLElement>("[data-do]");
  if (!button) return;
  const { result } = tabFor(tabId);
  const { do: action, selector, rule } = button.dataset;
  const all: readonly Finding[] = result.kind === "page" ? result.audit.findings : result.kind === "element" ? result.packet.findings : [];
  const finding = all.find((f) => f.selector === selector && f.ruleId === rule);
  if (action === "send") void sendToAgent(result);
  if (action === "copy") void copy(result);
  if (action === "stop") void bridge.ask({ type: "stop", folder: button.dataset["folder"] }).catch((e: unknown) => sayOfAgent(String(e)));
  if (action === "locate") {
    const check = "check" in result ? result.check : undefined;
    const done = check ? "Outlined on the page." : "Outlined what is in that place on this page. loupe found the problem in its own browser.";
    void quick({ type: "locate", selector: selector!, ...(check ? { check } : {}) }, ({ found }) => ({ shown: done, hidden: "That element is hidden at this window size, so there is nothing to outline.", gone: PREVIEW_SAYS["not found"] })[found]);
  }
  if (action === "preview" && "check" in result && finding?.fix) void preview(result, finding);
  if (action === "add-picture" && result.kind === "element") void addPicture(result);
  if (action === "drop-picture" && result.kind === "element") {
    setPicture(result, null);
    render();
    say("Picture taken out.");
  }
});
// A held key presses a button over and over, and these two take turns in one place.
document.addEventListener("keydown", (e) => {
  if (e.repeat && (e.target as Element).closest("[data-key=picture]")) e.preventDefault();
});

function radio(name: string, onChange: (value: string) => void): void {
  for (const input of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
    input.addEventListener("change", () => input.checked && onChange(input.value));
  }
}
radio("mode", (value) => {
  // Leaving Connected closes the connection, and loupe drops what this panel shared.
  connected = value === "connected";
  clearErrors();
  if (connected) bridge.connect(token.value.trim());
  else bridge.disconnect();
  render();
  void sync();
});
radio("agent", (value) => {
  agent = value;
  localStorage.setItem("loupe.agent", value);
  render();
});
// Fields apply a moment after typing stops, so nobody has to click somewhere else first.
function afterTyping(apply: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(apply, TYPING_PAUSE_MS);
  };
}
// An error goes away while typing. On leaving the field it would move the button being pressed.
folder.addEventListener("input", () => {
  fieldError("folder", "");
  localStorage.setItem("loupe.root", folder.value.trim());
});
token.addEventListener("input", afterTyping(() => {
  localStorage.setItem("loupe.token", token.value.trim());
  if (connected) bridge.connect(token.value.trim());
}));
const passOnRequest = afterTyping(() => {
  if (shared && link === "connected") void bridge.ask({ type: "request", request: requestFor(shared.tab, shared.picked) }).catch(() => {});
});
request.addEventListener("input", () => {
  fieldError("request", "");
  const { result, requests } = tabFor(tabId);
  if (!takesRequest(result)) return;
  requests.set(subjectOf(result), request.value);
  void syncPage(tabId); // at once, because the button in the page copies it
  passOnRequest();
});

$("inspect").addEventListener("click", () => {
  void quick({ type: "inspect", on: !tabFor(tabId).inspecting }, (state) => (state.inspecting ? "Click an element on the page." : "Stopped inspecting."));
});
$("scan").addEventListener("click", () => void scan());
$("responsive").addEventListener("click", () => void checkResponsive());
$("overflow").addEventListener("click", () =>
  void quick({ type: "overflow" }, (r) => {
    if (!r.scrolls) return "This page does not scroll sideways.";
    if (!r.count) return "This page scrolls sideways, but loupe could not find what sticks out.";
    return `${count(r.count, "element")} ${r.count === 1 ? "sticks" : "stick"} out past the edge, so the page scrolls sideways. Outlined for a moment.`;
  }),
);
$("focus-order").addEventListener("click", () => {
  void quick({ type: "focus-order" }, (state) => {
    if (!state.numbered) return "Focus order hidden.";
    return ["Numbers show the order the Tab key visits. Red ones have a manual tab order.", ...(state.frames ? ["A frame counts as one stop."] : []), ...state.unsure].join(" ");
  });
});
$("vision").addEventListener("change", (e) => {
  void quick({ type: "vision", cvd: (e.target as HTMLSelectElement).value }, (state) => (state.vision ? `Showing the page with ${state.vision}.` : "Showing the page as normal."));
});

// ---------- start ----------
folder.value = localStorage.getItem("loupe.root") ?? "";
token.value = localStorage.getItem("loupe.token") ?? "";
const savedAgent = document.querySelector<HTMLInputElement>(`input[name="agent"][value="${CSS.escape(localStorage.getItem("loupe.agent") ?? "")}"]`);
if (savedAgent) {
  savedAgent.checked = true;
  agent = savedAgent.value;
}

// What a page says by itself can come late, so nothing in it counts. The page is asked, and an answer from before a
// move is known by takeState. Other windows have their own panel.
browser.runtime.onMessage.addListener((message: PageNews, sender) => {
  if (message.type === "page-news" && sender.tab?.id !== undefined && sender.tab.windowId === windowId) void syncPage(sender.tab.id);
  return undefined;
});
browser.tabs.onActivated.addListener((info) => {
  if (info.windowId === windowId) void sync();
});
browser.tabs.onUpdated.addListener((id, change) => {
  if (change.url !== undefined && tabs.has(id)) {
    movedTo(id, change.url);
    if (id === tabId) render();
  }
  if (id === tabId && change.status === "complete") void sync();
});
// A tab that is closed, or that goes to another window, where another panel is the one to ask.
function tabGone(id: number): void {
  forget(id);
  tabs.get(id)?.line?.disconnect();
  tabs.delete(id);
}
browser.tabs.onRemoved.addListener(tabGone);
browser.tabs.onDetached.addListener(tabGone);
void browser.windows.getCurrent().then((w) => {
  windowId = w.id ?? -1;
  render();
  return sync();
});
