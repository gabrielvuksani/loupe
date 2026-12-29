import { at, contrastFailure, elementNotes, targetFailure } from "../analyze";
import { analyzePage } from "../page";
import { scoreFindings } from "../score";
import { systemFindings, systemPageFindings, type DesignSystem } from "../system";
import type { AnimationProbe } from "../motion";
import type { A11yNode, Audit, ElementPacket, ElementSnapshot, Finding, Severity } from "../types";
import { captureElement, capturePage, withoutTypedText } from "./capture";
import { describe, elementsIn, find, findAll, OVERLAY_TAG, type Place } from "./selector";

// WCAG 2.0, 2.1 and 2.2, levels A and AA.
const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SEVERITY: Record<string, Severity> = { critical: "high", serious: "high", moderate: "medium", minor: "low" };
const CONTROLS = "a[href], button, input:not([type=hidden]), select, textarea, summary";

// The parts of axe-core used here. Its own types leave out `commons`.
export interface Axe {
  setup(node: Element): unknown;
  teardown(): void;
  run(context: object, options: object): Promise<{ violations: AxeResult[]; incomplete: AxeResult[] }>;
  commons: {
    aria: { getRole(el: Element): string | null };
    text: { accessibleText(el: Element): string };
    dom: { isVisibleOnScreen(el: Element): boolean; isInTextBlock(el: Element, options: object): boolean };
  };
}
interface AxeCheck {
  id: string;
  message: string;
  data?: { fgColor?: string; bgColor?: string; contrastRatio?: number; expectedContrastRatio?: string; shadowColor?: string; messageKey?: string } | null;
}
interface AxeResult {
  id: string;
  impact?: string | null;
  help: string;
  nodes: Array<{ element?: Element; impact?: string | null; any: AxeCheck[]; all: AxeCheck[]; none: AxeCheck[] }>;
}

export interface Change {
  selector: string;
  property: string;
  to: string;
}
export interface AppliedChange extends Change {
  result: "applied" | "no effect" | "not found" | "matches several";
}

// What loupe can do inside a page. The panel and the daemon load the same built file, so
// they see the same elements, find the same problems and give the same score.
export type InPage = ReturnType<typeof createInPage>;

export function createInPage(axe: Axe) {
  // axe can only do one thing at a time.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job, job);
    last = next.catch(() => {});
    return next;
  };

  // A page, or one element and everything in it.
  async function check(scope: Element, system?: DesignSystem): Promise<Audit & { a11y?: A11yNode }> {
    const looked = lookThrough(axe, scope, system);
    const page = scope === document.documentElement ? capturePage() : null;
    const notes = page ? [...analyzePage(page), ...(system ? systemPageFindings(page, system) : [])] : [];
    const notChecked: string[] = [];
    let failures: Finding[] = [];
    let ran = true;
    try {
      const results = await axe.run(
        { include: [scope], exclude: Array.from(document.querySelectorAll(OVERLAY_TAG)) },
        { runOnly: { type: "tag", values: WCAG_AA }, resultTypes: ["violations", "incomplete"], elementRef: true, iframes: false, preload: false },
      );
      failures = results.violations.flatMap(toFindings);
      notChecked.push(...undecided(results.incomplete));
    } catch (e) {
      ran = false;
      notChecked.push(`Accessibility, because the check did not run (${e instanceof Error ? e.message : String(e)}).`);
    }
    const frames = Array.from(scope.querySelectorAll("iframe, frame")).filter(isShown).length;
    if (frames) notChecked.push(`${frames} embedded frame${frames === 1 ? "" : "s"}. Open ${frames === 1 ? "it" : "them"} in a tab to check ${frames === 1 ? "it" : "them"}.`);

    // One small control should not be both a failure and a note.
    const failed = new Set(failures.map((f) => `${f.ruleId} ${f.selector}`));
    const findings = [...failures, ...looked.notes.filter((n) => !failed.has(`${n.ruleId} ${n.selector}`)), ...notes];
    return { findings, score: ran ? scoreFindings(findings) : null, checked: looked.checked, notChecked, ...(looked.a11y ? { a11y: looked.a11y } : {}) };
  }

  return {
    describe,
    find,
    apply,
    overflowing,
    overflow: () => ({
      documentWidth: document.documentElement.scrollWidth,
      overflow: overflowing()
        .map((el) => ({ ...describe(el), overflowBy: el.getBoundingClientRect().right - document.documentElement.clientWidth }))
        .sort((a, b) => b.overflowBy - a.overflowBy)
        .slice(0, 10),
    }),
    runningAnimations,
    focused,
    blur: () => (activeElement() as HTMLElement | null)?.blur(),
    audit: (system?: DesignSystem): Promise<Audit> =>
      inTurn(async () => {
        const { a11y: _ofThePage, ...audit } = await check(document.documentElement, system);
        return audit;
      }),
    inspect: (el: Element): Promise<ElementPacket> =>
      inTurn(async () => {
        const snapshot = captureElement(el);
        return { ...snapshot, ...(await check(el)) };
      }),
  };
}

// loupe's own look at every visible element, with axe's help for names, roles and visibility.
function lookThrough(axe: Axe, scope: Element, system?: DesignSystem): { notes: Finding[]; checked: number; a11y?: A11yNode } {
  const notes: Finding[] = [];
  const offSystem = new Map<string, { finding: Finding; places: number }>();
  let checked = 0;
  axe.setup(document.documentElement);
  try {
    for (const el of elementsIn(scope)) {
      if (!isShown(el)) continue;
      checked++;
      const facts = factsFor(axe, el);
      const problems = facts ? elementNotes(facts) : [];
      if (problems.length) {
        const place = describe(el);
        notes.push(...problems.map((p) => at(place, p)));
      }
      if (system && ownText(el)) {
        const cs = getComputedStyle(el);
        for (const f of systemFindings({ selector: "", tag: el.localName, styles: { color: cs.color, fontSize: cs.fontSize } }, system)) {
          const seen = offSystem.get(f.message);
          if (seen) seen.places++;
          else offSystem.set(f.message, { finding: { ...f, ...describe(el) }, places: 1 });
        }
      }
    }
    for (const { finding, places } of offSystem.values()) {
      notes.push(places === 1 ? finding : { ...finding, message: `${finding.message} Used in ${places} places.` });
    }
    const role = axe.commons.aria.getRole(scope);
    const name = role ? withoutTypedText(axe.commons.text.accessibleText(scope), scope).slice(0, 120) : "";
    return { notes, checked, ...(role ? { a11y: { role, name } } : {}) };
  } finally {
    axe.teardown();
  }
}

// What the note rules need to know. Null for elements no rule looks at.
function factsFor(axe: Axe, el: Element): ElementSnapshot | null {
  const control = el.matches(CONTROLS);
  const tabindex = Number.parseInt(el.getAttribute("tabindex") ?? "", 10);
  const ownTextLength = ownText(el).length;
  if (!control && !el.hasAttribute("role") && !(tabindex > 0) && ownTextLength < 60) return null;
  if (!axe.commons.dom.isVisibleOnScreen(el)) return null;
  const { width, height } = el.getBoundingClientRect();
  const role = axe.commons.aria.getRole(el);
  return {
    selector: "",
    tag: el.localName,
    styles: { fontSize: getComputedStyle(el).fontSize },
    box: { width, height },
    ownTextLength,
    ...(role ? { a11y: { role, name: role === "link" ? axe.commons.text.accessibleText(el) : "" } } : {}),
    ...(tabindex > 0 ? { tabIndex: tabindex } : {}),
    ...(control ? { inline: axe.commons.dom.isInTextBlock(el, { noLengthCompare: true, includeInlineBlock: true }), browserSized: isBrowserSized(el) } : {}),
  };
}

function toFindings(result: AxeResult): Finding[] {
  return result.nodes.flatMap((node): Finding[] => {
    const el = node.element;
    if (!el) return [];
    const place: Place = describe(el);
    const checks = [...node.none, ...node.all, ...node.any];
    if (result.id === "color-contrast") {
      const seen = checks.find((c) => c.id === "color-contrast")?.data;
      if (!seen?.fgColor || !seen.bgColor || !seen.contrastRatio) return [];
      return [
        at(
          place,
          contrastFailure({
            foreground: seen.fgColor,
            background: seen.bgColor,
            ratio: seen.contrastRatio,
            needed: Number.parseFloat(seen.expectedContrastRatio ?? "4.5"),
            color: getComputedStyle(el).color,
            canFix: !seen.shadowColor && textColorDecides(el),
          }),
        ),
      ];
    }
    if (result.id === "target-size") {
      if (isBrowserSized(el)) return [];
      const { width, height } = el.getBoundingClientRect();
      return [at(place, targetFailure({ width, height, inline: getComputedStyle(el).display === "inline" }))];
    }
    return [
      at(place, {
        ruleId: `axe:${result.id}`,
        title: result.help,
        category: "a11y",
        severity: SEVERITY[node.impact ?? result.impact ?? "minor"] ?? "low",
        message: `${checks[0]?.message ?? result.help}.`.replace(/\.\.$/, "."),
      }),
    ];
  });
}

// axe files what it cannot decide separately. Say so, instead of passing over it.
function undecided(results: AxeResult[]): string[] {
  // An empty field has no text to measure.
  const texts = results.filter((r) => r.id === "color-contrast").flatMap((r) => r.nodes).filter((n) => !n.any.some((c) => c.data?.messageKey === "emptyValue")).length;
  const others = results.filter((r) => r.id !== "color-contrast");
  const things = others.reduce((n, r) => n + r.nodes.length, 0);
  return [
    ...(texts
      ? [`Contrast of ${texts} piece${texts === 1 ? "" : "s"} of text. A picture, a gradient or something else is in the way, or it is scrolled out of view. Check by eye.`]
      : []),
    ...(things ? [`${things} thing${things === 1 ? "" : "s"} only a person can decide: ${others.map((r) => r.help.toLowerCase()).join("; ")}.`] : []),
  ];
}

// True when the text's color property alone sets what is seen.
function textColorDecides(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (cs.webkitTextFillColor !== cs.color) return false;
  for (let n: Element | null = el; n; n = n.parentElement ?? ((n.getRootNode() as ShadowRoot).host ?? null)) {
    const { opacity, filter, mixBlendMode } = getComputedStyle(n);
    if (opacity !== "1" || filter !== "none" || mixBlendMode !== "normal") return false;
  }
  return true;
}

// WCAG 2.5.8 leaves out controls whose size the page did not touch. Draw the same control with no
// page styles and compare. The shadow root keeps the page's styles out.
function isBrowserSized(el: Element): boolean {
  if (!el.matches("button, input, select, textarea")) return false;
  const host = document.createElement(OVERLAY_TAG);
  host.style.cssText = "all: initial; position: fixed; left: 0; top: 0; visibility: hidden;";
  const plain = document.createElement(el.localName);
  for (const name of ["type", "size", "multiple", "rows", "cols", "value"]) {
    const value = el.getAttribute(name);
    if (value !== null) plain.setAttribute(name, value);
  }
  if (el.localName === "button") plain.textContent = el.textContent;
  host.attachShadow({ mode: "closed" }).append(plain);
  document.documentElement.append(host);
  const usual = plain.getBoundingClientRect();
  host.remove();
  const actual = el.getBoundingClientRect();
  const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1;
  // Only the sides that are small matter. A select is as wide as its longest option.
  return (actual.width >= 44 || same(actual.width, usual.width)) && (actual.height >= 44 || same(actual.height, usual.height));
}

function ownText(el: Element): string {
  let text = "";
  for (const node of el.childNodes) if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
  return text.trim();
}

function isShown(el: Element): boolean {
  if (!el.checkVisibility({ checkVisibilityCSS: true })) return false;
  const { width, height } = el.getBoundingClientRect();
  return width > 0 && height > 0;
}

// Try changes on the live page. Each one says what happened, so nothing fails quietly.
function apply(changes: readonly Change[]): AppliedChange[] {
  return changes.map((change) => {
    const found = findAll(change.selector);
    if (found.length !== 1) return { ...change, result: found.length ? "matches several" : "not found" };
    const el = found[0] as HTMLElement;
    const look = (): string => {
      const { width, height } = el.getBoundingClientRect();
      const value = getComputedStyle(el).getPropertyValue(change.property);
      return /^(min|max)-/.test(change.property) ? `${width} x ${height}` : value;
    };
    const before = look();
    // A transition would keep the old value on screen for a moment.
    const { transition } = el.style;
    el.style.setProperty("transition", "none", "important");
    el.style.setProperty(change.property, change.to, "important");
    const after = look();
    el.style.transition = transition;
    return { ...change, result: after === before ? "no effect" : "applied" };
  });
}

// Elements that make the page scroll sideways. None when it does not.
function overflowing(): Element[] {
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth <= width + 1) return [];
  return Array.from(elementsIn(document.body)).filter((el) => isShown(el) && el.getBoundingClientRect().right > width + 1);
}

// Animations that are playing now and never end.
function runningAnimations(): AnimationProbe[] {
  return document.getAnimations().flatMap((animation) => {
    const effect = animation.effect as KeyframeEffect | null;
    const timing = effect?.getComputedTiming();
    const el = effect?.target;
    if (animation.playState !== "running" || timing?.iterations !== Infinity || !(Number(timing.duration) > 0) || !el || !isShown(el)) return [];
    return [{ ...describe(el), name: (animation as CSSAnimation).animationName ?? animation.id ?? "scripted" }];
  });
}

function activeElement(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

// The control with keyboard focus, or null when nothing has it.
function focused(): (Place & { box: { x: number; y: number; width: number; height: number }; typing: boolean }) | null {
  const el = activeElement();
  if (!el || el === document.body || el === document.documentElement) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  const typing = el.matches("textarea, [contenteditable]:not([contenteditable=false])") || (el as HTMLInputElement).selectionStart != null;
  return { ...describe(el), box: { x, y, width, height }, typing };
}
