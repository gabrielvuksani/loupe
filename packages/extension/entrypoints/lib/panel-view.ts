import type { Audit, ElementPacket, Finding, ProfileDelta } from "@loupe/engine";
import { count, escapeHtml, fixHtml, scoreHtml, severityHtml } from "./html";

export interface ResponsiveReport {
  url: string;
  profiles: Array<Audit & { profile: string }>;
  delta: ProfileDelta;
}

export type Result =
  | { kind: "empty" }
  | { kind: "loading"; text: string }
  | { kind: "problem"; title: string; detail: string }
  | { kind: "page"; audit: Audit; url: string; before?: number }
  | { kind: "element"; packet: ElementPacket; before?: number }
  | { kind: "responsive"; report: ResponsiveReport };

export interface Mode {
  connected: boolean;
  agent: string;
}

const SHOWN_FIRST = 3;
const isFailure = (f: Finding): boolean => f.category !== "note";

// What is under "Results", in the order it is read. The request box sits between summary and action.
export interface ResultParts {
  summary: string;
  // The one main button. It says what it does, made from the same values it acts on.
  action: string;
  findings: string;
}

export function resultParts(result: Result, mode: Mode): ResultParts {
  const only = (summary: string): ResultParts => ({ summary, action: "", findings: "" });
  switch (result.kind) {
    case "empty":
      return only(`<p class="empty">Scan the page, or inspect one element, to see what loupe finds.</p>`);
    case "loading":
      return only(`<p class="loading"><span class="spinner" aria-hidden="true"></span>${escapeHtml(result.text)}</p>`);
    case "problem":
      return only(`<div class="problem"><h3>${escapeHtml(result.title)}</h3><p>${escapeHtml(result.detail)}</p></div>`);
    case "page": {
      const { audit, before } = result;
      const problems = count(audit.findings.filter(isFailure).length, "problem");
      return {
        summary: card("This page", scoreHtml(audit.score, before), summary(audit)),
        action: audit.findings.some(isFailure) ? primary(mode, `Send ${problems} to ${mode.agent}`, `Copy ${problems} for your agent`) : "",
        findings: findingsHtml(audit),
      };
    }
    case "element": {
      const { packet, before } = result;
      const name = packet.a11y?.name || packet.text;
      const about = [packet.a11y?.role, name ? `"${name}"` : ""].filter(Boolean).join(", ");
      return {
        summary: card(packet.label ?? packet.tag, scoreHtml(packet.score, before), about),
        action: primary(mode, `Send to ${mode.agent}`, "Copy for your agent"),
        findings: findingsHtml(packet, packet.selector),
      };
    }
    case "responsive":
      return responsiveParts(result.report);
  }
}

function card(title: string, score: string, about: string): string {
  return `<div class="card"><div class="row"><h3>${escapeHtml(title)}</h3>${score}</div>${about ? `<p class="sub">${escapeHtml(about)}</p>` : ""}</div>`;
}

function primary(mode: Mode, send: string, copy: string): string {
  return mode.connected
    ? `<button class="act gold full" data-do="send" data-key="primary">${escapeHtml(send)}</button>`
    : `<button class="act gold full" data-do="copy" data-key="primary">${escapeHtml(copy)}</button>`;
}

function summary(audit: Audit): string {
  const failures = audit.findings.filter(isFailure);
  const kinds = new Set(failures.map((f) => f.ruleId)).size;
  const notes = audit.findings.length - failures.length;
  const found = failures.length ? `${count(kinds, "kind")} of problem in ${count(failures.length, "place")}` : "";
  return [found, notes ? count(notes, "note") : "", `${count(audit.checked, "element")} checked`].filter(Boolean).join(", ");
}

function findingsHtml(audit: Audit, inside?: string): string {
  const failures = audit.findings.filter(isFailure);
  const notes = audit.findings.filter((f) => !isFailure(f));
  const none =
    failures.length || audit.score === null
      ? ""
      : `<p class="empty">No accessibility failures found in ${count(audit.checked, "element")}. Automatic checks miss things, so also try this with only the keyboard.</p>`;
  return `${uncheckedHtml(audit.notChecked)}${none}${groupsHtml(failures, { inside, canPreview: true })}
    ${notes.length ? `<details class="notes" data-key="notes"><summary data-key="notes-toggle">${count(notes.length, "note")} to judge yourself, not scored</summary>${groupsHtml(notes, { inside })}</details>` : ""}`;
}

function uncheckedHtml(reasons: readonly string[]): string {
  if (!reasons.length) return "";
  return `<div class="unchecked"><h4>Not checked</h4><ul>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul></div>`;
}

interface GroupOptions<T> {
  // The picked element. Places that are the element itself do not repeat its name.
  inside?: string | undefined;
  // Fixes can be tried on the page these were found on.
  canPreview?: boolean;
  extra?: (f: T) => string;
}

// One block per problem, with every place it was found.
function groupsHtml<T extends Finding>(findings: readonly T[], { inside, canPreview = false, extra = () => "" }: GroupOptions<T> = {}): string {
  const groups = new Map<string, T[]>();
  for (const f of findings) groups.set(f.ruleId, [...(groups.get(f.ruleId) ?? []), f]);
  return [...groups]
    .map(([rule, group]) => {
      const first = group[0]!;
      const places = group.map((f) => placeHtml(f, f.selector === inside, canPreview, extra(f)));
      const more = places.splice(SHOWN_FIRST);
      const rest = more.length
        ? `<details data-key="more-${rule}"><summary data-key="more-${rule}-toggle">${count(more.length, "more place")}</summary><ul>${more.join("")}</ul></details>`
        : "";
      return `<section class="group"><h4>${severityHtml(first.severity, !isFailure(first))} ${escapeHtml(first.title)}${group.length > 1 ? ` <span class="n">${count(group.length, "place")}</span>` : ""}</h4><ul>${places.join("")}</ul>${rest}</section>`;
    })
    .join("");
}

function placeHtml(f: Finding, isPicked: boolean, canPreview: boolean, extra: string): string {
  const label = escapeHtml(f.label ?? f.selector);
  const onPage = f.selector !== ":root" && !f.selector.startsWith("css-property:");
  const key = `${f.ruleId} ${f.selector}`;
  const data = `data-selector="${escapeHtml(f.selector)}" data-rule="${escapeHtml(f.ruleId)}"`;
  const locate = onPage ? `<button class="act" data-do="locate" data-key="locate ${escapeHtml(key)}" ${data}>Locate<span class="vh"> ${label}</span></button>` : "";
  const preview = canPreview && onPage && f.fix && isFailure(f) ? `<button class="act" data-do="preview" data-key="preview ${escapeHtml(key)}" ${data}>Preview fix<span class="vh"> on ${label}</span></button>` : "";
  return `<li class="place">${isPicked ? "" : `<p class="where">${label}</p>`}<p>${escapeHtml(f.message)}</p>${extra}${fixHtml(f)}${locate || preview ? `<div class="buttons">${locate}${preview}</div>` : ""}</li>`;
}

function responsiveParts({ profiles, delta }: ResponsiveReport): ResultParts {
  const shared = delta.common.filter(isFailure);
  const some = delta.divergent.filter(isFailure);
  const names = profiles.map((p) => p.profile).join(", ");
  const scores = profiles.map((p) => `<li><span>${escapeHtml(p.profile)}</span>${scoreHtml(p.score)}</li>`).join("");
  const clean = !shared.length && !some.length && profiles.every((p) => p.score !== null);
  return {
    summary: `<div class="card"><h3>Sizes and themes</h3><ul class="scores">${scores}</ul></div>`,
    action: "",
    findings: `${uncheckedHtml([...new Set(profiles.flatMap((p) => p.notChecked))])}${clean ? `<p class="empty">No failures found as ${escapeHtml(names)}.</p>` : ""}
      ${shared.length ? `<h4 class="part">Everywhere</h4>${groupsHtml(shared)}` : ""}
      ${some.length ? `<h4 class="part">Only in some</h4>${groupsHtml(some, { extra: (f) => `<p class="in">${escapeHtml(f.in.join(", "))}</p>` })}` : ""}`,
  };
}

export interface Job {
  agent: string;
  folder: string;
  log: string;
  phase: "running" | "ended";
  end?: "finished" | "stopped" | "failed" | "unknown";
  message?: string;
  files?: string[] | null;
}

// The agent at work. The panel fills in the log itself, so it can grow without redrawing this.
export function jobHtml(job: Job): string {
  const agent = escapeHtml(job.agent);
  const key = escapeHtml(job.folder);
  const log = `<details class="log" data-key="log ${key}" ${job.phase === "running" ? "open" : ""}><summary data-key="log-toggle ${key}">What it said</summary><pre tabindex="0" role="group" data-key="log-text ${key}" aria-label="What ${agent} said" data-log="${key}"></pre></details>`;
  if (job.phase === "running") {
    return `<div class="job"><div class="row"><h3>${agent} is working</h3><button class="act" data-do="stop" data-key="stop ${key}" data-folder="${key}">Stop</button></div><p class="where">${key}</p>${log}</div>`;
  }
  const title = { finished: `${agent} finished`, stopped: `${agent} was stopped`, failed: `${agent} did not finish`, unknown: `Lost track of ${agent}` }[job.end ?? "unknown"];
  return `<div class="job ${job.end === "finished" ? "" : "problem"}"><h3>${title}</h3>${job.message ? `<p>${escapeHtml(job.message)}</p>` : ""}${filesHtml(job)}${log}</div>`;
}

function filesHtml({ end, files }: Job): string {
  if (end === "unknown") return `<p>The connection dropped while it was working. Look at your project to see what changed.</p>`;
  if (!files) return `<p>This folder is not a git project, so loupe cannot list what changed.</p>`;
  if (!files.length) return `<p>No files changed.</p>`;
  return `<p>${count(files.length, "file")} changed while it ran:</p><ul class="files">${files.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>${end === "finished" ? "<p>Check the page again to see if it worked.</p>" : ""}`;
}
