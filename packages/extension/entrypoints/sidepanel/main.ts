import { elementPrompt, pagePrompt, type ElementPacket, type Finding } from "@loupe/engine";
import { AnswerError, createBridgeClient, type BridgeState } from "../lib/bridge-client";
import { count, renderInto } from "../lib/html";
import type { PageState, PreviewOutcome, Replies, Reply, ToPage } from "../lib/messages";
import { jobHtml, resultParts, type Job, type ResponsiveReport, type Result } from "../lib/panel-view";

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const folder = $<HTMLInputElement>("folder");
const token = $<HTMLInputElement>("token");
const request = $<HTMLTextAreaElement>("request");
const title = $("results-title");

// ---------- what the panel knows ----------
// What was found belongs to the tab it was found in, and to one load of its page.
interface Tab {
  page?: string;
  inspecting: boolean;
  numbered: boolean;
  vision: string;
  picks: number;
  result: Result;
  // Counts checks, so a slow answer to an earlier one is dropped.
  turn: number;
}
const tabs = new Map<number, Tab>();
const lines = new Map<number, ReturnType<typeof browser.tabs.connect>>();
const jobs = new Map<string, Job>();
let windowId = -1;
let tabId = -1;
let connected = false;
let agent = "Claude Code";
let link: BridgeState = "off";
// The last element picked in this window, for agents that ask. It lasts until its page goes away.
let shared: { tab: number; packet: ElementPacket } | null = null;

const freshTab = (): Tab => ({ inspecting: false, numbered: false, vision: "", picks: 0, result: { kind: "empty" }, turn: 0 });
function tabFor(id: number): Tab {
  if (!tabs.has(id)) tabs.set(id, freshTab());
  return tabs.get(id)!;
}

// ---------- drawing ----------
function render(): void {
  const tab = tabFor(tabId);
  $("mode-note").textContent = connected
    ? `When you press Send, or when your agent asks, ${agent} gets what you picked: page text, HTML and a picture. ${agent} sends that to its own AI provider.`
    : "The checks run in your browser. loupe sends nothing anywhere.";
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
  const parts = resultParts(tab.result, { connected, agent });
  renderInto($("summary"), parts.summary);
  $("request-box").hidden = !parts.action;
  renderInto($("action"), parts.action, title);
  renderInto($("findings"), parts.findings, title);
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

// One line at the bottom that screen readers read out. It stays until something else happens.
function say(text: string): void {
  $("status").textContent = text;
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
  const full = { ...message, page: tabFor(id).page };
  let reply: Reply<Replies[M["type"]]>;
  try {
    reply = await browser.tabs.sendMessage(id, full);
  } catch {
    // The tab was open before loupe was, or it is a page loupe cannot reach.
    try {
      await browser.scripting.executeScript({ target: { tabId: id }, files: ["/content-scripts/content.js"] });
      reply = await browser.tabs.sendMessage(id, full);
    } catch {
      throw new Unreachable();
    }
  }
  if ("error" in reply) throw new Error(reply.error);
  return reply.ok;
}

function problem(title: string, e: unknown): Result {
  return e instanceof Unreachable
    ? { kind: "problem", title: "loupe can't check this page", detail: "It works on normal websites, not on Chrome's own pages or the Chrome Web Store. Open the site you want to check and try again." }
    : { kind: "problem", title, detail: e instanceof Error ? e.message : String(e) };
}

// Run one check in the current tab. It always ends in a result or a reason.
async function check(loading: string, failed: string, work: (id: number, tab: Tab) => Promise<Result>, done: (r: Result) => string): Promise<void> {
  const [id, tab] = [tabId, tabFor(tabId)];
  const turn = ++tab.turn;
  tab.result = { kind: "loading", text: loading };
  clearErrors();
  render();
  showResults();
  say(loading);
  const result = await work(id, tab).catch((e: unknown) => problem(failed, e));
  if (turn !== tab.turn || tabs.get(id) !== tab) return;
  tab.result = result;
  if (id !== tabId) return;
  render();
  say(result.kind === "problem" ? result.title : done(result));
}

function scan(before?: number | null): Promise<void> {
  return check(
    "Checking the page",
    "The page could not be checked",
    async (id) => {
      const { url, ...audit } = await ask(id, { type: "scan" });
      return { kind: "page", audit, url, ...(typeof before === "number" ? { before } : {}) };
    },
    (r) => (r.kind === "page" ? `Checked ${count(r.audit.checked, "element")}. ${count(r.audit.findings.filter((f) => f.category !== "note").length, "problem")}.` : ""),
  );
}

function checkResponsive(): Promise<void> {
  return check(
    "Opening the page in loupe's own browser, signed out, in several sizes and themes. This can take a minute.",
    "The page could not be checked in other sizes",
    async (id) => {
      const { url = "" } = await browser.tabs.get(id);
      if (!/^https?:/i.test(url)) throw new Unreachable();
      return { kind: "responsive", report: (await bridge.ask({ type: "responsive", url }))["report"] as ResponsiveReport };
    },
    () => "Checked sizes and themes.",
  );
}

// Something small a page does at once. Problems go to the status line.
async function quick<M extends ToPage>(message: M, then: (reply: Replies[M["type"]]) => string): Promise<void> {
  try {
    say(then(await ask(tabId, message)));
  } catch (e) {
    const p = problem("That did not work", e);
    if (p.kind === "problem") say(e instanceof Unreachable ? `${p.title}. ${p.detail}` : p.detail);
  }
}

// ---------- the page says what it is doing ----------
function onPageState(id: number, state: PageState): void {
  const known = tabs.get(id);
  const tab = known && (known.page === state.page || known.page === undefined) ? known : freshTab();
  const reloaded = tab !== known;
  tabs.set(id, tab);
  Object.assign(tab, { page: state.page, inspecting: state.inspecting, numbered: state.numbered, vision: state.vision });
  if (state.inspecting) holdLine(id);
  const news = state.packet !== null && state.picks !== tab.picks;
  tab.picks = state.picks;
  if (reloaded) forget(id);
  if (news) {
    tab.turn++;
    tab.result = { kind: "element", packet: state.packet!, ...(state.before === undefined ? {} : { before: state.before }) };
    share({ tab: id, packet: state.packet! });
  }
  if (id !== tabId) return;
  render();
  if (!news) return;
  clearErrors();
  showResults();
  say(`Picked ${state.packet!.label ?? state.packet!.tag}.`);
}

// While this line is open the page may keep picking. Closing the panel cuts it.
function holdLine(id: number): void {
  if (lines.has(id)) return;
  const line = browser.tabs.connect(id, { name: "loupe-panel" });
  line.onDisconnect.addListener(() => void lines.delete(id));
  lines.set(id, line);
}

// Bring the panel in line with the tab on screen, and tell its page the settings.
async function sync(): Promise<void> {
  const [active] = await browser.tabs.query({ active: true, windowId });
  if (active?.id === undefined) return;
  const id = active.id;
  if (id !== tabId) {
    tabId = id;
    say("");
    clearErrors();
    render();
  }
  try {
    const reply = (await browser.tabs.sendMessage(id, { type: "sync", connected, request: request.value } satisfies ToPage)) as Reply<PageState>;
    if ("ok" in reply) onPageState(id, reply.ok);
  } catch {
    // No loupe in this page yet. If one was there before, the page has gone and so has what was found in it.
    const tab = tabFor(id);
    if (tab.page !== undefined) {
      tabs.set(id, freshTab());
      forget(id);
    }
    if (id === tabId) render();
  }
}

// ---------- talking to loupe on this computer ----------
const bridge = createBridgeClient({
  onState(state) {
    link = state;
    if (state === "connected") publish();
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
    say(event.phase === "started" ? `${who} is working.` : `${who} ${end === "finished" ? "finished" : end === "stopped" ? "was stopped" : "did not finish"}.`);
  },
});

function share(next: typeof shared): void {
  shared = next;
  publish();
}
// The page this was picked on has gone.
function forget(id: number): void {
  if (shared?.tab === id) share(null);
}
function publish(): void {
  if (!connected || link !== "connected") return;
  void bridge.ask({ type: "select", packet: shared?.packet ?? null, request: request.value }).catch(() => {}); // sent again on reconnect
}

function clearErrors(): void {
  $("send-error").textContent = "";
  fieldError("folder", "");
  fieldError("request", "");
}

async function sendToAgent(result: Result): Promise<void> {
  clearErrors();
  const nothingToFix = result.kind === "element" && result.packet.findings.length === 0;
  if (nothingToFix && !request.value.trim()) return fieldError("request", "loupe found no problems here, so say what you want changed.");
  if (!folder.value.trim()) return fieldError("folder", "Enter the project folder first.");
  const what = result.kind === "element" ? { packet: result.packet } : result.kind === "page" ? { page: { url: result.url, score: result.audit.score, findings: failures(result.audit.findings) } } : {};
  try {
    await bridge.ask({ type: "send", agent, folder: folder.value, request: request.value, ...what });
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (e instanceof AnswerError && e.field === "folder") fieldError("folder", text);
    else $("send-error").textContent = text;
  }
}

const failures = (findings: Finding[]): Finding[] => findings.filter((f) => f.category !== "note");

async function copy(result: Result): Promise<void> {
  const text =
    result.kind === "element"
      ? elementPrompt(result.packet as ElementPacket, request.value)
      : result.kind === "page"
        ? pagePrompt(failures(result.audit.findings), request.value, { url: result.url, score: result.audit.score })
        : "";
  await navigator.clipboard.writeText(text).then(
    () => say("Copied. Paste it into your agent."),
    () => say("Chrome did not allow copying. Click in this panel and try again."),
  );
}

const OUTCOMES: Record<PreviewOutcome, string> = {
  fixed: "Fixed on the page. It is only a preview, so reloading undoes it.",
  "still failing": "Tried on the page, but the problem is still there.",
  "no effect": "The change did nothing. Something else on the page overrides it.",
  "not found": "That element is no longer on the page. Scan it again.",
};

async function preview(finding: Finding): Promise<void> {
  const tab = tabFor(tabId);
  const before = tab.result.kind === "page" ? tab.result.audit.score : undefined;
  let outcome: PreviewOutcome | undefined;
  await quick({ type: "preview", selector: finding.selector, ruleId: finding.ruleId, changes: finding.fix!.changes }, (r) => OUTCOMES[(outcome = r.outcome)]);
  // The same check of the whole page, so nothing else that is wrong drops off the list.
  if (before === undefined || !outcome || outcome === "not found") return;
  await scan(before);
  say(OUTCOMES[outcome]);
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
  if (action === "stop") void bridge.ask({ type: "stop", folder: button.dataset["folder"] }).catch((e: unknown) => say(String(e)));
  if (action === "locate") void quick({ type: "locate", selector: selector! }, ({ found }) => (found ? "Outlined on the page." : OUTCOMES["not found"]));
  if (action === "preview" && finding?.fix) void preview(finding);
});

function radio(name: string, onChange: (value: string) => void): void {
  for (const input of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
    input.addEventListener("change", () => input.checked && onChange(input.value));
  }
}
radio("mode", (value) => {
  // Leaving Connected takes back what was shared.
  if (value !== "connected" && link === "connected") void bridge.ask({ type: "select", packet: null }).catch(() => {});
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
// An error goes away while typing. On leaving the field it would move the button being pressed.
folder.addEventListener("input", () => fieldError("folder", ""));
request.addEventListener("input", () => fieldError("request", ""));
folder.addEventListener("change", () => localStorage.setItem("loupe.root", folder.value.trim()));
token.addEventListener("change", () => {
  localStorage.setItem("loupe.token", token.value.trim());
  if (connected) bridge.connect(token.value.trim());
});
request.addEventListener("change", () => {
  publish();
  void sync();
});

$("inspect").addEventListener("click", () => {
  const id = tabId;
  void quick({ type: "inspect", on: !tabFor(id).inspecting }, (state) => {
    onPageState(id, state);
    return state.inspecting ? "Click an element on the page." : "Stopped inspecting.";
  });
});
$("scan").addEventListener("click", () => void scan());
$("responsive").addEventListener("click", () => void checkResponsive());
$("overflow").addEventListener("click", () =>
  void quick({ type: "overflow" }, (r) => (r.count ? `${count(r.count, "element")} stick out past the edge, so the page scrolls sideways. They are outlined for a moment.` : "This page does not scroll sideways.")),
);
$("focus-order").addEventListener("click", () => {
  const id = tabId;
  void quick({ type: "focus-order" }, (state) => {
    onPageState(id, state);
    return state.numbered ? "Numbers show the order the Tab key visits. Red ones have a manual tab order." : "Focus order hidden.";
  });
});
$("vision").addEventListener("change", (e) => {
  const id = tabId;
  void quick({ type: "vision", cvd: (e.target as HTMLSelectElement).value }, (state) => {
    onPageState(id, state);
    return state.vision ? `Showing the page with ${state.vision}.` : "Showing the page as normal.";
  });
});

// ---------- start ----------
folder.value = localStorage.getItem("loupe.root") ?? "";
token.value = localStorage.getItem("loupe.token") ?? "";
const savedAgent = document.querySelector<HTMLInputElement>(`input[name="agent"][value="${CSS.escape(localStorage.getItem("loupe.agent") ?? "")}"]`);
if (savedAgent) {
  savedAgent.checked = true;
  agent = savedAgent.value;
}

browser.runtime.onMessage.addListener((message: PageState, sender) => {
  // Other windows have their own panel.
  if (message.type === "page-state" && sender.tab?.id !== undefined && sender.tab.windowId === windowId) onPageState(sender.tab.id, message);
  return undefined;
});
browser.tabs.onActivated.addListener((info) => {
  if (info.windowId === windowId) void sync();
});
browser.tabs.onUpdated.addListener((id, change) => {
  if (id === tabId && change.status === "complete") void sync();
});
browser.tabs.onRemoved.addListener((id) => {
  tabs.delete(id);
  forget(id);
});
void browser.windows.getCurrent().then((w) => {
  windowId = w.id ?? -1;
  render();
  return sync();
});
