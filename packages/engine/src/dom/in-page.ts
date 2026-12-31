import { at, contrastFailure, EASY_TARGET_PX, elementNotes, MIN_TARGET_PX, targetFailure } from "../analyze";
import { analyzePage } from "../page";
import { scoreFindings } from "../score";
import { systemFindings, systemPageFindings, type DesignSystem } from "../system";
import type { AnimationProbe } from "../motion";
import type { A11yNode, Audit, ElementPacket, ElementSnapshot, Finding, Severity } from "../types";
import { boxAround, isBox, keepsLayoutIn } from "./boxes";
import { captureElement, capturePage } from "./capture";
import { handOver, wordsOf } from "./hand-over";
import { nameWithoutTyped, type AxeNode } from "./name";
import { describe, find, findAll, type Place } from "./place";
import { activeElement, elementsIn, isClear, isShown, letterColor, openModal, OVERLAY_TAG, own, ownText, parentOf, seenElement, showsText, VISION_FILTER_ID, type Seen } from "./selector";
import { CONTROLS, holdsPage, tabOrder } from "./tab-order";
import { cleanAddress, typedOnPage, type Typed } from "./typed";

// WCAG 2.0, 2.1 and 2.2, levels A and AA.
const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SEVERITY: Record<string, Severity> = { critical: "high", serious: "high", moderate: "medium", minor: "low" };

const TEXT_INPUTS = new Set(["text", "search", "url", "tel", "password", "email", "number"]);

// The parts of axe-core used here. Its own types leave out `commons`.
export interface Axe {
  setup(node: Element): AxeNode;
  teardown(): void;
  run(context: object, options: object): Promise<{ violations: AxeResult[]; incomplete: AxeResult[]; passes: AxeResult[] }>;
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

type Locator = (el: Element) => Place;

// What loupe can do inside a page. The panel and the daemon load the same built file, so
// they see the same elements, find the same problems and give the same score.
export type InPage = ReturnType<typeof createInPage>;

export function createInPage(axe: Axe) {
  // The controls that keyboard focus has been on since these checks were loaded.
  const visited = new WeakSet<Element>();
  let top: HTMLElement | null = null;
  // The control that focus was on when it was last asked for, or that is looked at again.
  let current: Element | null = null;
  // Controls to look at again, each with where it was and how far everything on the page was scrolled then.
  const kept: Array<{ el: Element; at: DOMRect; scrolled: Map<Element, ScrollToOptions> }> = [];
  // An element of loupe's own takes focus. The number makes it the very first stop of the Tab key.
  const takeFocus = (): void => {
    top = document.createElement(OVERLAY_TAG);
    top.tabIndex = 1;
    top.style.cssText = "all: initial; position: fixed;";
    (openModal() ?? document.body).prepend(top);
    top.focus({ preventScroll: true });
  };
  const blur = (): void => {
    const el = activeElement();
    if (el) (own(el) as HTMLElement).blur();
  };
  const focusAgain = (): void => {
    if (current) (own(current) as HTMLElement).focus({ preventScroll: true });
  };
  // axe can only do one thing at a time.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job, job);
    last = next.catch(() => {});
    return next;
  };

  // A page, or one element and everything in it.
  async function check(scope: Element, typed: Typed, system: DesignSystem | undefined, seen: Seen | undefined): Promise<Audit & { a11y?: A11yNode }> {
    const locate: Locator = (el) => {
      const place = describe(el, typed.words);
      seen?.elements.set(place.selector, new WeakRef(el));
      return place;
    };
    const page = scope === document.documentElement ? capturePage() : null;
    const notes = page ? [...analyzePage(page), ...(system ? systemPageFindings(page, system) : [])] : [];
    const notChecked: string[] = [];
    let looked: Looked = { notes: [], checked: 0, frames: 0 };
    let failures: Finding[] = [];
    let ran = true;
    try {
      looked = lookThrough(axe, scope, typed, locate, system);
      const results = await axe.run(
        { include: [scope], exclude: Array.from(document.querySelectorAll(OVERLAY_TAG)) },
        // What passed is a long list, and only a check of one element needs it, to say if a fix worked.
        { runOnly: { type: "tag", values: WCAG_AA }, resultTypes: ["violations", "incomplete", ...(page ? [] : ["passes"])], elementRef: true, iframes: false, preload: false },
      );
      failures = results.violations.flatMap((r) => toFindings(r, locate));
      notChecked.push(...undecided(results.incomplete));
      if (!page) for (const r of results.passes) for (const { element } of r.nodes) if (element) seen?.passed.push({ ruleId: ruleIdOf(r.id), el: new WeakRef(element) });
    } catch (e) {
      ran = false;
      // What it had read of the page would stop every check after this one.
      axe.teardown();
      notChecked.push(`Accessibility, because the check did not run (${e instanceof Error ? e.message : String(e)}).`);
    }
    const { frames } = looked;
    if (frames) notChecked.push(`${frames} embedded frame${frames === 1 ? "" : "s"}. Open ${frames === 1 ? "it" : "them"} in a tab to check ${frames === 1 ? "it" : "them"}.`);

    // One small control should not be both a failure and a note.
    const failed = new Set(failures.map((f) => `${f.ruleId} ${f.selector}`));
    const findings = [...failures, ...looked.notes.filter((n) => !failed.has(`${n.ruleId} ${n.selector}`)), ...notes];
    return handOver({ findings, score: ran ? scoreFindings(findings) : null, checked: looked.checked, notChecked, ...(looked.a11y ? { a11y: looked.a11y } : {}) }, typed.words);
  }

  return {
    describe: (el: Element): Place => describe(el, typedOnPage().words),
    find,
    apply,
    overflowing,
    pastTheEdge,
    tabOrder,
    overflow: () => {
      const { words } = typedOnPage();
      return {
        documentWidth: document.documentElement.clientWidth + pastTheEdge(),
        overflow: overflowing()
          .map((el) => ({ el, overflowBy: reachOf(el) }))
          .sort((a, b) => b.overflowBy - a.overflowBy)
          .slice(0, 10)
          .map(({ el, overflowBy }) => ({ ...describe(el, words), overflowBy })),
      };
    },
    runningAnimations,
    // The next press of the Tab key starts at the top of the page, or of the open dialog. Chrome goes on
    // from where focus was last, or from the part an address points to, also when nothing has focus now.
    // So an element of loupe's own takes that place, and it has to stay until the key is pressed.
    focusTheTop: takeFocus,
    // The control with keyboard focus, or null when nothing has it.
    focused: () => {
      top?.remove();
      current = activeElement();
      if (current) visited.add(current);
      return focusOn(current);
    },
    // How many stops of the Tab key have not had focus yet. A frame cannot be looked into from here.
    notVisited: (): number => tabOrder().stops.filter(({ el }) => !holdsPage(el) && !visited.has(el)).length,
    blur,
    // Remembers where that control is, to look at it again later. The number asks for it.
    keep: (): number => kept.push({ el: current!, at: own(current!).getBoundingClientRect(), scrolled: scrolledParts() }) - 1,
    // Scrolls the page and everything in it to where it was for that control.
    scrollBack: (n: number): void => {
      const { scrolled } = kept[n]!;
      for (const part of scrolledParts().keys()) if (!scrolled.has(part)) scrollAtOnce(part, { left: 0, top: 0 });
      for (const [part, place] of scrolled) scrollAtOnce(part, place);
    },
    // Whether that control is in its place again, and nothing has focus. A list that only keeps the rows on screen
    // has made a new one by now, and the selector finds that.
    isBack: ({ n, selector }: { n: number; selector: string }): boolean => {
      const { el, at } = kept[n]!;
      const isThere = (one: Element | null): boolean => {
        // One that is gone or hidden still has a place, and that can be the same one. One without a size can be
        // there: the real check box behind a drawn one has none.
        if (!one || !own(one).checkVisibility({ checkVisibilityCSS: true })) return false;
        const now = own(one).getBoundingClientRect();
        return (["x", "y", "width", "height"] as const).every((side) => Math.abs(now[side] - at[side]) < 1);
      };
      const there = [el, find(selector)].find(isThere) ?? null;
      if (there) current = there;
      return there !== null && isNothing(activeElement());
    },
    // Gives focus back to that control. After a key press, Chrome shows it the same way as for the key.
    focusAgain,
    // Focus goes from that control to another one, as it does for a person. That one is loupe's own, and goes.
    moveOn: (): void => {
      focusAgain();
      takeFocus();
      top?.remove();
      blur();
    },
    // Where focus is now, compared with that control. Asking does not count as a visit.
    focusIsOn: (): "it" | "something else" | "nothing" => {
      const el = activeElement();
      return isNothing(el) ? "nothing" : el === current ? "it" : "something else";
    },
    // `seen` is filled with the elements that were found. `address` is the one of this page, to share.
    audit: (system?: DesignSystem, seen?: Seen): Promise<Audit & { address: string }> =>
      inTurn(async () => {
        const typed = typedOnPage();
        const address = cleanAddress(location.href, typed.words);
        const { a11y: _ofThePage, ...audit } = await check(document.documentElement, typed, system, seen);
        return { ...audit, address };
      }),
    inspect: (el: Element, seen?: Seen): Promise<ElementPacket> =>
      inTurn(async () => {
        const typed = typedOnPage();
        const snapshot = { ...captureElement(el, typed.words), ...wordsOf(el, typed) };
        return { ...snapshot, ...(await check(el, typed, undefined, seen)) };
      }),
  };
}

interface Looked {
  notes: Finding[];
  checked: number;
  frames: number;
  a11y?: A11yNode;
}

// loupe's own look at every visible element, with axe's help for names, roles and visibility.
function lookThrough(axe: Axe, scope: Element, typed: Typed, locate: Locator, system?: DesignSystem): Looked {
  const notes: Finding[] = [];
  const offSystem = new Map<string, { finding: Finding; places: number }>();
  let checked = 0;
  let frames = 0;
  // axe would go round and round in such a form, and the page with it.
  for (const el of elementsIn(document.documentElement)) {
    if (el instanceof HTMLFormElement && el.parentNode !== own(el).parentNode) throw new Error("a form on this page has a field called parentNode");
  }
  const tree = axe.setup(document.documentElement);
  try {
    for (const el of elementsIn(scope)) {
      if (!isShown(el)) continue;
      checked++;
      if (holdsPage(el)) frames++;
      const facts = factsFor(axe, el);
      const problems = facts ? elementNotes(facts) : [];
      if (problems.length) {
        const place = locate(el);
        notes.push(...problems.map((p) => at(place, p)));
      }
      if (system && showsText(el)) {
        const color = letterColor(el);
        for (const f of systemFindings({ selector: "", tag: own(el).localName, styles: { ...(color ? { color } : {}), fontSize: getComputedStyle(el).fontSize } }, system)) {
          const seen = offSystem.get(f.message);
          if (seen) seen.places++;
          else offSystem.set(f.message, { finding: { ...f, ...locate(el) }, places: 1 });
        }
      }
    }
    for (const { finding, places } of offSystem.values()) {
      notes.push(places === 1 ? finding : { ...finding, message: `${finding.message} Used in ${places} places.` });
    }
    const role = axe.commons.aria.getRole(scope);
    const name = role ? nameWithoutTyped(axe.commons.text.accessibleText, scope, tree, typed) : "";
    return { notes, checked, frames, ...(role ? { a11y: { role, name } } : {}) };
  } finally {
    axe.teardown();
  }
}

// What the note rules need to know. Null for elements no rule looks at.
function factsFor(axe: Axe, el: Element): ElementSnapshot | null {
  const { localName: tag } = own(el);
  const control = own(el).matches(CONTROLS);
  const tabindex = Number.parseInt(own(el).getAttribute("tabindex") ?? "", 10);
  const ownTextLength = ownText(el).length;
  if (!control && !own(el).hasAttribute("role") && !(tabindex > 0) && ownTextLength < 60) return null;
  if (!axe.commons.dom.isVisibleOnScreen(el)) return null;
  const { width, height } = own(el).getBoundingClientRect();
  const role = axe.commons.aria.getRole(el);
  return {
    selector: "",
    tag,
    styles: { fontSize: getComputedStyle(el).fontSize },
    box: { width, height },
    ownTextLength,
    ...(role ? { a11y: { role, name: role === "link" ? axe.commons.text.accessibleText(el) : "" } } : {}),
    ...(tabindex > 0 ? { tabIndex: tabindex } : {}),
    ...(control ? { inline: axe.commons.dom.isInTextBlock(el, { noLengthCompare: true, includeInlineBlock: true }), browserSized: isBrowserSized(el, EASY_TARGET_PX) } : {}),
  };
}

// Two rules have words and fixes of loupe's own. The others keep the name axe gives them.
const OWN_RULES: Record<string, string> = { "color-contrast": "contrast", "target-size": "target-size" };
const ruleIdOf = (axeId: string): string => OWN_RULES[axeId] ?? `axe:${axeId}`;

// Some of axe's messages quote an attribute, and a page can keep what somebody typed in one. Its name is
// enough to find it. The ones about a role that is none end with it.
function withoutValues({ id, message }: Pick<AxeCheck, "id" | "message">, el: Element): string {
  if (id.endsWith("role")) return message.replace(/: .*$/s, "");
  return Array.from(own(el).attributes).reduce((text, { value }) => text.replaceAll(`="${value}"`, "").replaceAll(` \`${value.trim()}\``, ""), message);
}

function toFindings(result: AxeResult, locate: Locator): Finding[] {
  return result.nodes.flatMap((node): Finding[] => {
    const el = node.element;
    if (!el) return [];
    const place = locate(el);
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
      if (isBrowserSized(el, MIN_TARGET_PX)) return [];
      const { width, height } = own(el).getBoundingClientRect();
      return [at(place, targetFailure({ width, height, inline: getComputedStyle(el).display === "inline", scaled: isScaled(el) }))];
    }
    return [
      at(place, {
        ruleId: ruleIdOf(result.id),
        title: result.help,
        category: "a11y",
        severity: SEVERITY[node.impact ?? result.impact ?? "minor"] ?? "low",
        message: `${checks[0] ? withoutValues(checks[0], el) : result.help}.`.replace(/\.\.$/, "."),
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
  for (let n: Element | null = el; n; n = parentOf(n)) {
    const { opacity, filter, mixBlendMode } = getComputedStyle(n);
    if (opacity !== "1" || (filter !== "none" && !filter.includes(VISION_FILTER_ID)) || mixBlendMode !== "normal") return false;
  }
  return fillFollowsColor(el);
}

// A page can paint text with -webkit-text-fill-color, even in the same color. An animation that is
// taken back at once shows whether the fill goes along with a new color. The page is not changed.
function fillFollowsColor(el: Element): boolean {
  const test = own(el).animate({ color: ["rgb(1, 2, 3)", "rgb(1, 2, 3)"] }, { duration: 1000, fill: "both" });
  test.pause();
  const { color, webkitTextFillColor } = getComputedStyle(el);
  test.cancel();
  return color === webkitTextFillColor;
}

// True when the page draws the element larger or smaller than its own styles say.
function isScaled(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return true;
  const { width, height } = own(el).getBoundingClientRect();
  const { offsetWidth, offsetHeight } = own(el);
  return Math.abs(width - offsetWidth) > 1 || Math.abs(height - offsetHeight) > 1;
}

// The styles that set how wide and how tall a control is. The second group only does so around text.
// Nearly every site resets the font and the borders of all its controls, also of those without any.
const OWN_SIZE = { any: ["appearance"], width: ["width", "min-width", "max-width"], height: ["height", "min-height", "max-height"] };
const TEXT_SIZE = {
  any: ["font-size", "font-family", "font-weight"],
  width: ["padding-left", "padding-right", "border-left-width", "border-right-width", "letter-spacing"],
  height: ["padding-top", "padding-bottom", "border-top-width", "border-bottom-width", "line-height"],
};
const HOLDS_NO_TEXT = "input:is([type=checkbox], [type=radio], [type=range], [type=color])";

// WCAG 2.5.8 leaves out controls whose size the page did not touch. Only the sides under `limit`
// matter. Each must be what the browser makes of the same control with the same content, and the
// page must have left the styles behind it alone.
function isBrowserSized(el: Element, limit: number): boolean {
  if (!own(el).matches("button, input, select, textarea, summary")) return false;
  const { width, height } = el.getBoundingClientRect();
  const narrow = width < limit;
  const low = height < limit;
  if (!narrow && !low) return false;
  const host = document.createElement(OVERLAY_TAG);
  host.style.cssText = "all: initial; position: fixed; left: 0; top: 0; visibility: hidden;";
  const plain = plainCopy(el);
  // The shadow root keeps the page's styles out.
  host.attachShadow({ mode: "closed" }).append(plain);
  document.documentElement.append(host);
  try {
    const usual = plain.getBoundingClientRect();
    if ((narrow && Math.abs(width - usual.width) > 1) || (low && Math.abs(height - usual.height) > 1)) return false;
    const [mine, theirs] = [el.computedStyleMap(), plain.computedStyleMap()];
    return (el.matches(HOLDS_NO_TEXT) ? [OWN_SIZE] : [OWN_SIZE, TEXT_SIZE])
      .flatMap((styles) => [...styles.any, ...(narrow ? styles.width : []), ...(low ? styles.height : [])])
      .every((name) => String(mine.get(name)) === String(theirs.get(name)));
  } finally {
    host.remove();
  }
}

// The same control with the same content and none of the page's styles. Pictures become boxes of the
// same size, so nothing is loaded and no code of the page runs.
function plainCopy(el: Element): HTMLElement {
  const plain = document.createElement(el.localName);
  for (const name of ["type", "size", "multiple", "rows", "cols", "value"]) {
    const value = el.getAttribute(name);
    if (value !== null) plain.setAttribute(name, value);
  }
  if (el instanceof HTMLSelectElement) plain.append(...Array.from(el.options, (o) => new Option(o.label)));
  if (el.matches("button, summary")) plain.append(...contentOf(el));
  return plain;
}

function contentOf(el: Element): Node[] {
  return Array.from(own(el).childNodes).flatMap((node): Node[] => {
    if (node.nodeType === Node.TEXT_NODE) return [document.createTextNode(node.nodeValue ?? "")];
    if (!(node instanceof Element) || !isShown(node)) return [];
    const copy = document.createElement("span");
    const { width, height } = own(node).getBoundingClientRect();
    if (own(node).matches("svg, img, canvas, video, picture")) copy.style.cssText = `display: inline-block; width: ${width}px; height: ${height}px`;
    else {
      copy.style.display = getComputedStyle(node).display;
      copy.append(...contentOf(node));
    }
    return [copy];
  });
}

// Try changes on the live page. Each one says what happened, so nothing fails quietly.
// With `seen`, they go to the elements that check found, wherever those are now.
function apply(changes: readonly Change[], seen?: Seen): AppliedChange[] {
  return changes.map((change) => {
    const found = seen ? [seenElement(seen, change.selector)].filter((el) => el !== null) : findAll(change.selector);
    if (found.length !== 1) return { ...change, result: found.length ? "matches several" : "not found" };
    const target = found[0] as HTMLElement;
    const el = own(target);
    const look = (): string => {
      const { width, height } = el.getBoundingClientRect();
      const value = getComputedStyle(target).getPropertyValue(change.property);
      return /^(min|max)-/.test(change.property) ? `${width} x ${height}` : value;
    };
    const before = look();
    const running = new Set(el.getAnimations());
    el.style.setProperty(change.property, change.to, "important");
    // A transition would keep the old value on screen for a moment. Ending it leaves the element's own
    // settings for transitions alone.
    for (const a of el.getAnimations()) if (a instanceof CSSTransition && !running.has(a)) a.cancel();
    const after = look();
    return { ...change, result: after === before ? "no effect" : "applied" };
  });
}

// How far the page scrolls sideways, in pixels. 0 when it does not, or when it cuts off what sticks
// out. The browser takes that setting from <html>, or from <body> when <html> has none.
function pastTheEdge(): number {
  const root = document.documentElement;
  const [html, body] = [root, document.body].map((el) => getComputedStyle(el).overflowX);
  const past = root.scrollWidth - root.clientWidth;
  return past <= 1 || /hidden|clip/.test(html === "visible" ? body! : html!) ? 0 : past;
}

// Elements that make the page scroll sideways. None when it does not.
function overflowing(): Element[] {
  if (!pastTheEdge()) return [];
  return Array.from(elementsIn(document.body)).filter((el) => isShown(el) && reachOf(el) > 1);
}

// How far an element sticks out on the side the page scrolls to. That is the left when the body reads
// from the right. Measured from where the page starts, because it may be scrolled sideways now.
function overflowOf(el: Element): number {
  const { left, right } = own(el).getBoundingClientRect();
  return readsFromRight() ? -(left + window.scrollX) : right + window.scrollX - document.documentElement.clientWidth;
}
const readsFromRight = (): boolean => getComputedStyle(document.body).direction === "rtl";

// How much of that the page scrolls to. Nothing when the element is fixed to the window, or when something
// around it cuts it off or scrolls by itself.
function reachOf(el: Element): number {
  let past = overflowOf(el);
  for (let n = boxAround(el); n && n !== document.body && past > 1; n = boxAround(n)) {
    if (n === "window") return 0;
    if (!cutsOff(n)) continue;
    past = Math.min(past, overflowOf(n) + clipMargin(n) * scaleOf(n));
    if (past <= overflowOf(n)) return 0;
  }
  return past;
}

// How many pixels of the window one pixel of an element's own styles is. A page can zoom or scale a part of it.
function scaleOf(el: Element): number {
  const { offsetWidth } = own(el) as HTMLElement;
  return offsetWidth ? own(el).getBoundingClientRect().width / offsetWidth : 1;
}

// How far past its edge a box still shows what is in it, on the side the page scrolls to, in its own pixels. A
// box can leave such a margin for shadows, when it cuts off on every side and does not scroll by itself.
function clipMargin(el: Element): number {
  const style = getComputedStyle(el) as CSSStyleDeclaration & { overflowClipMargin?: string };
  const margin = style.overflowClipMargin ?? "";
  const isBoth = (overflow: string): boolean => style.overflowX === overflow && style.overflowY === overflow;
  if (keepsLayoutIn(style) || !(isBoth("clip") || (isBoth("visible") && style.contain.includes("paint")))) return 0;
  const [border, padding] = readsFromRight() ? [style.borderLeftWidth, style.paddingLeft] : [style.borderRightWidth, style.paddingRight];
  const from = (margin.includes("border-box") ? 0 : Number.parseFloat(border)) + (margin.includes("content-box") ? Number.parseFloat(padding) : 0);
  return Number.parseFloat(/[\d.]+px/.exec(margin)?.[0] ?? "0") - from;
}

// True when the page does not scroll to what sticks out of an element.
function cutsOff(el: Element): boolean {
  const style = getComputedStyle(el);
  return isBox(style) && (style.overflowX !== "visible" || style.contain.includes("paint") || keepsLayoutIn(style));
}

// Animations that are playing now and never end.
function runningAnimations(): AnimationProbe[] {
  const { words } = typedOnPage();
  return document.getAnimations().flatMap((animation) => {
    const effect = animation.effect as KeyframeEffect | null;
    const timing = effect?.getComputedTiming();
    const el = effect?.target;
    if (animation.playState !== "running" || timing?.iterations !== Infinity || !(Number(timing.duration) > 0) || !el || !isShown(el)) return [];
    return [{ ...describe(el, words), name: (animation as CSSAnimation).animationName ?? animation.id ?? "scripted" }];
  });
}

// Everything that is scrolled now, the page itself too, and how far.
function scrolledParts(): Map<Element, ScrollToOptions> {
  const parts = new Map<Element, ScrollToOptions>();
  for (const el of elementsIn(document.documentElement)) {
    const { scrollLeft: left, scrollTop: top } = own(el);
    if (left || top) parts.set(el, { left, top });
  }
  return parts;
}
// Also where the page's styles would make a slow movement of it.
const scrollAtOnce = (part: Element, place: ScrollToOptions): void => own(part).scrollTo({ ...place, behavior: "instant" });

const isNothing = (el: Element | null): el is null => !el || el === document.body || el === document.documentElement;

function focusOn(el: Element | null): (Place & { box: { x: number; y: number; width: number; height: number }; typing: boolean; frame: boolean }) | null {
  if (isNothing(el)) return null;
  const { x, y, width, height } = own(el).getBoundingClientRect();
  return { ...describe(el, typedOnPage().words), box: { x, y, width, height }, typing: showsCursor(el), frame: Boolean(holdsPage(el)) };
}

// A blinking cursor says where focus is. A field that cannot be changed has none, and a page can make
// it clear.
function showsCursor(el: Element): boolean {
  const holdsText = el instanceof HTMLInputElement ? TEXT_INPUTS.has(el.type) : el instanceof HTMLTextAreaElement || (own(el) as HTMLElement).isContentEditable;
  return holdsText && own(el).matches(":read-write") && !isClear(getComputedStyle(el).caretColor);
}
