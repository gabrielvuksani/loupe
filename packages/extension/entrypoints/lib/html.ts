import type { Finding, Severity } from "@loupe/engine";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function severityHtml(severity: Severity, isNote = false): string {
  const word = isNote ? "Note" : { high: "High", medium: "Medium", low: "Low" }[severity];
  return `<span class="sev ${isNote ? "note" : severity}">${word}</span>`;
}

export function fixHtml(f: Finding): string {
  if (!f.fix) return "";
  const changes = f.fix.changes.map((c) => `<li>${escapeHtml(c.property)}: ${escapeHtml(c.from)} &rarr; ${escapeHtml(c.to)}</li>`);
  return `<ul class="fix" aria-label="Fix">${changes.join("")}</ul>`;
}

export function scoreHtml(score: number | null, before?: number): string {
  if (score === null) return `<span class="score">Not scored</span>`;
  const change = before !== undefined && before !== score ? `${before} &rarr; ` : "";
  const better = change && score > before! ? " better" : "";
  return `<span class="score${better}"><span class="vh">Accessibility score </span>${change}${score}/100</span>`;
}

const drawn = new WeakMap<HTMLElement, string>();

// Replace what is inside `host` and keep the reader's place: the focused control and any open
// lists. If the focused control is gone, focus goes to `fallback` instead of the top of the page.
// The same content is left alone, because a button replaced while it is being pressed does nothing.
export function renderInto(host: HTMLElement, html: string, fallback?: HTMLElement | null): void {
  if (drawn.get(host) === html && host.hasChildNodes()) return;
  drawn.set(host, html);
  const root = host.getRootNode() as Document | ShadowRoot;
  const active = root.activeElement;
  const hadFocus = active !== null && active !== host && host.contains(active);
  const key = active?.getAttribute("data-key");
  const open = new Set([...host.querySelectorAll("details[open]")].map((d) => d.getAttribute("data-key")));
  host.innerHTML = html;
  for (const d of host.querySelectorAll("details")) if (open.has(d.getAttribute("data-key"))) d.open = true;
  if (hadFocus) (key ? (host.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? fallback) : fallback)?.focus();
}
