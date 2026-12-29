import type { ElementPacket } from "@loupe/engine";
import { cautionHtml, count, escapeHtml, fixHtml, nothingFailed, scoreHtml, severityHtml } from "./html";

export type PopoverState = { checking: string; problem?: string } | { packet: ElementPacket; before?: number; said?: string };

// The popover never sends anything to an agent. A page can move it or cover it to steal a click,
// so the most it can do is copy, or try a fix on the page. Sending is in the side panel.
export function popoverHtml(state: PopoverState, connected: boolean): string {
  const close = `<button class="x" data-do="close" data-key="close" aria-label="Close">&times;</button>`;
  if ("checking" in state) {
    return `<div class="head"><h2 class="tag">${escapeHtml(state.checking)}</h2>${close}</div>
      <p class="text">${state.problem ? escapeHtml(state.problem) : "Checking&hellip;"}</p>`;
  }
  const { packet: p, before, said } = state;
  const role = p.a11y && p.a11y.role !== p.tag ? `<span class="role">${escapeHtml(p.a11y.role)}</span>` : "";
  const size = p.box ? `<p class="meta">${Math.round(p.box.width)} x ${Math.round(p.box.height)}px</p>` : "";
  const text = p.a11y?.name || p.text;
  const picture = p.screenshot?.startsWith("data:image/") ? `<img class="shot" alt="" src="${escapeHtml(p.screenshot)}">` : "";
  const canPreview = p.findings.some((f) => f.category === "a11y" && f.fix);
  const failures = p.findings.filter((f) => f.category === "a11y").length;
  const notes = p.findings.length - failures;
  const summary = [failures ? count(failures, "problem") : "", notes ? count(notes, "note") : ""].filter(Boolean).join(", ");
  const list = p.findings.map((f) => {
    const where = f.selector === p.selector ? "" : `<p class="where">${escapeHtml(f.label ?? f.selector)}</p>`;
    return `<li>${severityHtml(f.severity, f.category === "note")} <b>${escapeHtml(f.title)}</b>${where}<p>${escapeHtml(f.message)}</p>${fixHtml(f)}</li>`;
  });
  return `<div class="head"><h2 class="tag">${escapeHtml(p.label ?? p.tag)}</h2>${role}${scoreHtml(p.score, before)}${close}</div>
    ${size}${picture}${text ? `<p class="text">"${escapeHtml(text)}"</p>` : ""}
    <div class="actions">
      <button class="act gold" data-do="copy" data-key="copy">Copy for your agent</button>
      ${canPreview ? `<button class="act" data-do="preview" data-key="preview">Preview fix</button>` : ""}
    </div>
    ${said ? `<p class="hint">${escapeHtml(said)}</p>` : ""}
    ${connected ? `<p class="hint">To send this to your agent, use the side panel.</p>` : ""}
    ${cautionHtml(p.notChecked, "Not checked")}
    ${
      list.length
        ? `<details data-key="findings"><summary data-key="findings-toggle">${summary}</summary><ul class="findings">${list.join("")}</ul></details>`
        : p.score === null ? "" : `<p class="hint">${nothingFailed(p.notChecked, "No problems found here.")}</p>`
    }`;
}
