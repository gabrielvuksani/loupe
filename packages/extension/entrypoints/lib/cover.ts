import { anyShadowRoot, closestAround, copiesIn, EDGE, elementsIn, isInside, isOutOfReach, OVERLAY_TAG, own, parentOf, TYPED_FIELD, typedIn, typedOnPage, VISION_FILTER_ID } from "@loupe/engine";

interface Covers {
  // Shows everything again that was hidden in this frame.
  __loupeUncover?: () => void;
}

export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface CoverOptions {
  // Hide it, before the picture. Without this it only looks, after the picture.
  hide: boolean;
  // After this time nothing is hidden any more, and what is hidden shows again a moment later.
  until: number;
  grace: number;
  // What the picture is of: the element that was picked, and that with a little room around it.
  picked: Area;
  area: Area;
}
// What a frame says. One inside the page does not know what the picture is of. It speaks for all that can be
// seen in it, and that only counts when a frame is in the picture.
export interface Cover {
  isTop: boolean;
  // Something hidden is in the picture.
  inArea: boolean;
  frameInArea: boolean;
  // Something typed could still be seen in it.
  unsure: boolean;
}

const CUT = "inset(50%)";
const EDITOR = ":read-write:not(input, textarea)";
const FAINT = 0.1;
const ROOM = 6; // for a border around a field

// Hides everything a person typed and every copy of it that is drawn, and says whether all of it is out of
// sight. An element is hidden as a whole, however it paints its letters, by an animation that is over at once
// and stays. That puts no style or attribute into the page. False when loupe could not hide something, and
// then there is no picture.
export async function coverTyped({ hide, until, grace, picked, area: asked }: CoverOptions): Promise<Cover | false> {
  try {
    const isTop = window === window.top;
    const area = isTop ? asked : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    if (hide) {
      if (!(await hideAll(until, grace, () => look(area).all))) return false;
    }
    const { all, copies, unsure } = look(area);
    if (!all.every(isHidden)) return false;
    const isSeenIn = (el: Element): boolean => {
      const box = own(el).getBoundingClientRect();
      return box.width > 0 && box.height > 0 && touch(box, area);
    };
    return {
      isTop,
      inArea: all.some(isSeenIn),
      frameInArea: Array.from(elementsIn(document.documentElement, anyShadowRoot)).some((el) => own(el).matches("iframe, frame, object, embed") && isSeenIn(el)),
      // When one copy is all there is to see, nothing is left to show.
      unsure: unsure || (isTop && copies.some((el) => covers(own(el).getBoundingClientRect(), picked))),
    };
  } catch {
    return false;
  }
}

async function hideAll(until: number, grace: number, find: () => Element[]): Promise<boolean> {
  const page = globalThis as Covers;
  page.__loupeUncover?.();
  if (Date.now() >= until) return false;
  const hidden: Animation[] = [];
  const hold = (el: Element, frames: PropertyIndexedKeyframes): void => {
    const cover = own(el).animate(frames, { duration: 1, fill: "forwards" });
    cover.finish();
    hidden.push(cover);
  };
  // In case nobody asks for it, because the picture is long over or loupe's background has ended.
  const timer = setTimeout(() => page.__loupeUncover?.(), until + grace - Date.now());
  page.__loupeUncover = () => {
    clearTimeout(timer);
    for (const cover of hidden) cover.cancel();
    delete page.__loupeUncover;
  };
  for (const el of find()) hold(el, { clipPath: [CUT, CUT] });
  // The picture shows the page's own colors.
  if (document.documentElement.style.filter.includes(VISION_FILTER_ID)) hold(document.documentElement, { filter: ["none", "none"] });
  // Two frames, so everything has been drawn without them. A frame that is out of view never draws.
  await new Promise<void>((done) => {
    setTimeout(done, 200);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
  return true;
}

// ---------- what to hide ----------
interface Look {
  // Fields, copies and boxes, each to be hidden as a whole.
  all: Element[];
  copies: Element[];
  unsure: boolean;
}

// First the fields. Then every copy that is drawn, whatever its field looks like, by the same rule that takes
// copies out of the text. What is left is a field that shows nothing itself, over something that is no text,
// or that says it in another form: a canvas, a card number with dots, one or two letters.
function look(area: Area): Look {
  const fields = Array.from(elementsIn(document.documentElement, anyShadowRoot)).filter((el) => holdsTyped(el) && isDrawn(el) && !isOutOfReach(el));
  const clear = fields.filter((el) => canHaveFocus(el) && touch(own(el).getBoundingClientRect(), area) && !isEmpty(el) && showsNothing(el));
  const typed = typedOnPage();
  if (!typed.length && !clear.length) return { all: fields, copies: [], unsure: false };

  const drawn = drawnIn(new Set(fields));
  const copies = copiesAmong(drawn, typed);
  const shown = clear.map((field) => shownBy(field, drawn, copies));
  return { all: [...fields, ...copies, ...shown.flatMap((s) => (s instanceof Element ? s : []))], copies, unsure: shown.includes("unsure") };
}

// Half a date has no value yet, and a password that Chrome filled in keeps its value from scripts. An
// editor can hold anything, so it always counts.
function holdsTyped(el: Element): boolean {
  if (own(el).matches(TYPED_FIELD)) return (el as HTMLInputElement).value !== "" || (el as HTMLInputElement).validity.badInput || own(el).matches(":autofill");
  const { parentElement } = own(el);
  return own(el).matches(EDITOR) && !(parentElement && own(parentElement).matches(EDITOR));
}
const isEmpty = (el: Element): boolean => !own(el).matches(TYPED_FIELD) && !typedIn(el).join("").trim();
const hasBox = (el: Element): boolean => getComputedStyle(el).display !== "contents";
const isDrawn = (el: Element): boolean => own(el).checkVisibility() || !hasBox(el);

// Chrome still paints these when they are cut, and what has no box cannot be.
const canBeCut = (el: Element): boolean => hasBox(el) && !own(el).matches("option, optgroup, legend");
// The page's own style can be stronger, and an open menu is drawn apart from the editor it is in.
const isHidden = (el: Element): boolean => canBeCut(el) && getComputedStyle(el).clipPath === CUT && !own(el).querySelector(":popover-open, :modal");

const touch = (a: Area, b: Area): boolean => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
const covers = (a: Area, b: Area): boolean => a.left <= b.left + 1 && a.right >= b.right - 1 && a.top <= b.top + 1 && a.bottom >= b.bottom - 1;

// ---------- everything drawn, in the order of the page ----------
interface Drawn {
  el: Element;
  text: string;
  box: () => Area;
}
const PICTURES = "canvas, img, svg, video, object, embed, iframe";
// Words that an element draws without having them inside.
const OWN_WORDS = [
  ["input:is([type=submit], [type=button], [type=reset])", "value"],
  ["input, textarea", "placeholder"],
  ["option, optgroup", "label"],
  ["img", "alt"],
] as const;

function drawnIn(fields: ReadonlySet<Element>): Drawn[] {
  const drawn: Drawn[] = [];
  const known = new Map<Element, boolean>();
  const shows = (el: Element): boolean => {
    let does = known.get(el);
    if (does === undefined) {
      // Without a box of its own it shows where it is, and a list that is closed shows what is chosen in it.
      const around = el instanceof HTMLOptionElement && el.selected ? el.closest("select") : hasBox(el) ? null : parentOf(el);
      does = own(el).checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) || (around !== null && shows(around));
      known.set(el, does);
    }
    return does;
  };
  const add = (el: Element, text: string, box = (): Area => own(el).getBoundingClientRect()): void => {
    if (text.trim() && shows(el)) drawn.push({ el, text, box });
  };
  const visit = (el: Element): void => {
    if (own(el).localName === OVERLAY_TAG || fields.has(el)) return;
    if (own(el).matches(PICTURES) && shows(el)) drawn.push({ el, text: "", box: () => own(el).getBoundingClientRect() });
    for (const [which, name] of OWN_WORDS) if (own(el).matches(which) && !(el as HTMLImageElement).naturalWidth) add(el, own(el).getAttribute(name) ?? "");
    add(el, wordsInStyle(el, "::before"));
    // What is in a text area is not drawn as it is in the HTML.
    if (!(el instanceof HTMLTextAreaElement)) {
      for (const node of childrenAsShown(el)) {
        if (node instanceof Element) visit(node);
        else if (node instanceof Text) add(el, node.data, () => rangeOf(node));
      }
    }
    add(el, wordsInStyle(el, "::after"));
  };
  visit(document.documentElement);
  return drawn;
}

function childrenAsShown(el: Element): Iterable<Node> {
  const root = anyShadowRoot(el);
  if (root) return root.childNodes;
  const slotted = el instanceof HTMLSlotElement ? el.assignedNodes() : [];
  return slotted.length ? slotted : own(el).childNodes;
}

function rangeOf(node: Node): Area {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

function wordsInStyle(el: Element, part: "::before" | "::after"): string {
  const { content } = getComputedStyle(el, part);
  if (!content.includes('"')) return "";
  return Array.from(content.matchAll(/"((?:[^"\\]|\\.)*)"/gs), ([, words]) => words!.replace(/\\(?:([\da-f]{1,6}) ?|(.))/gis, (_, hex: string | undefined, c: string) => (hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : c))).join("");
}

// The nearest elements around every text that is part of a copy. A copy can be spread over several.
function copiesAmong(drawn: readonly Drawn[], typed: readonly string[]): Element[] {
  const found = copiesIn(drawn.map((d) => d.text).join(EDGE), typed);
  const copies = new Set<Element>();
  let at = 0;
  let next = 0;
  for (const { el, text } of drawn) {
    const end = at + text.length;
    while (next < found.length && found[next]![1] <= at) next++;
    if (next < found.length && found[next]![0] < end) copies.add(closestAround(el, canBeCut) ?? document.documentElement);
    at = end + EDGE.length;
  }
  return [...copies];
}

// ---------- a field that shows nothing itself ----------
const alphaOf = (color: string): number => Number(/^rgba\(.*, ([\d.e-]+)\)$/.exec(color)?.[1] ?? /\/ ([\d.e-]+)\)$/.exec(color)?.[1] ?? 1);
const isFaint = (colors: string): boolean => (colors.match(/[\w-]+\([^()]*\)/g) ?? []).every((color) => alphaOf(color) < FAINT);

// Clear letters can still have a shadow or an outline, or be cut out of a background.
function hasClearLetters(el: Element): boolean {
  const { webkitTextFillColor, textShadow, webkitTextStrokeWidth, backgroundClip } = getComputedStyle(el);
  return isFaint(webkitTextFillColor) && isFaint(textShadow) && webkitTextStrokeWidth === "0px" && !backgroundClip.includes("text");
}

// Nobody can type in a field that is invisible, and pages have many: on a tab that is not chosen, in a menu that
// is closed, or to measure how tall another one has to be. One that is only faded out takes focus.
const canHaveFocus = (el: Element): boolean => getComputedStyle(el).visibility === "visible";

// Every box around it fades it out a little more, also out of a web component and a slot.
function showsNothing(el: Element): boolean {
  let left = 1;
  for (let n: Element | null = el; n && left >= FAINT; n = parentOf(n)) left *= Number(getComputedStyle(n).opacity);
  return left < FAINT || [el, ...own(el).querySelectorAll("*")].every(hasClearLetters);
}

// What shows the letters of such a field: the largest box in its own place, when everything drawn there is in
// it, or a copy that lies over it. Otherwise nobody can say.
function shownBy(field: Element, drawn: readonly Drawn[], copies: readonly Element[]): Element | "a copy" | "unsure" {
  const place = own(field).getBoundingClientRect();
  let box: Element | null = null;
  for (let n = parentOf(field); n; n = parentOf(n)) {
    if (!hasBox(n)) continue;
    const { width, height } = own(n).getBoundingClientRect();
    if (width > place.width + ROOM || height > place.height + ROOM) break;
    box = n;
  }
  const inPlace = drawn.filter((d) => touch(d.box(), place));
  if (box && inPlace.every(({ el }) => isInside(el, box))) return box;
  return copies.some((el) => touch(own(el).getBoundingClientRect(), place)) ? "a copy" : "unsure";
}
