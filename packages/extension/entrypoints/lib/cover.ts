import {
  anyShadowRoot, boxAround, closestAround, copiesIn, EDGE, elementsIn, isBox, isInert, isInside, isOutOfReach, openModal, OVERLAY_TAG, own, ownText, parentOf, TYPED_FIELD, typedIn, typedOnPage, VISION_FILTER_ID,
} from "@loupe/engine";
import { grow, isWithin, meet, without, type Area } from "./area";

interface Covers {
  // Shows everything again that was hidden.
  __loupeUncover?: () => void;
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
// What the page says about a picture.
export interface PageCover {
  isTop: true;
  view: { width: number; height: number };
  // Something that would be seen in the picked element itself was hidden.
  leftOut: boolean;
  // Where a filled field can be seen, and where a frame can. These are to be gray in the picture.
  fields: Area[];
  frames: Area[];
  // What is left of the picked element without the fields and the copies.
  rest: Area[];
}
// A frame does not know where it is on the page. It only says whether something typed can be seen in it.
export interface FrameCover {
  isTop: false;
  leftOut: boolean;
}
export type Cover = PageCover | FrameCover;

const CUT = "inset(50%)";
const EDITOR = ":read-write:not(input, textarea)";
const FRAMES = "iframe, frame, object, embed";
const PICTURES = `canvas, img, svg, video, ${FRAMES}`;

// Hides everything a person typed and every copy of it that is drawn, and says where the fields are. An
// element is hidden as a whole, however it paints its letters, by an animation that is over at once and stays.
// That puts no style or attribute into the page. False when loupe could not hide something, and then there is
// no picture.
export async function coverTyped({ hide, until, grace, picked, area }: CoverOptions): Promise<Cover | false> {
  try {
    if (window !== window.top) {
      const { fields, copies } = look();
      return { isTop: false, leftOut: placesOf(fields, inWindow(), inWindow()).fields.length > 0 || [...fields, ...copies].some((el) => isSeenIn(el, inWindow())) };
    }
    // Zoomed in with two fingers, the picture is of another part of the page.
    if (window.visualViewport?.scale !== 1) return false;
    let places: Places | null = null;
    if (hide) {
      const { fields, copies } = look();
      // Before anything is hidden, because then nothing can say any more what lies on top of it.
      places = placesOf(fields, area, picked);
      if (!(await hideAll([...fields, ...copies, ...places.also], until, grace))) return false;
    }
    const { fields, copies } = look();
    if (![...fields, ...copies, ...(places?.also ?? [])].every(isHidden)) return false;
    if (!places) {
      (globalThis as Covers).__loupeUncover?.();
      places = placesOf(fields, area, picked);
    }
    return {
      isTop: true,
      view: { width: window.innerWidth, height: window.innerHeight },
      leftOut: places.fields.some((place) => meet(place, picked)) || copies.some((el) => isSeenIn(el, picked)),
      fields: places.fields,
      frames: places.frames,
      rest: without(meet(picked, inWindow()) ?? picked, [...places.fields, ...copies.map(areaOf)]),
    };
  } catch {
    return false;
  }
}

async function hideAll(els: readonly Element[], until: number, grace: number): Promise<boolean> {
  const page = globalThis as Covers;
  page.__loupeUncover?.();
  if (Date.now() >= until) return false;
  const hidden: Animation[] = [];
  // In case nobody asks for it, because the picture is long over or loupe's background has ended.
  const timer = setTimeout(() => page.__loupeUncover?.(), until + grace - Date.now());
  page.__loupeUncover = () => {
    clearTimeout(timer);
    for (const cover of hidden) cover.cancel();
    delete page.__loupeUncover;
  };
  for (const el of els) hidden.push(hold(el, { clipPath: CUT }));
  // The picture shows the page's own colors.
  if (document.documentElement.style.filter.includes(VISION_FILTER_ID)) hidden.push(hold(document.documentElement, { filter: "none" }));
  // Two frames, so everything has been drawn without them.
  await new Promise<void>((done) => {
    setTimeout(done, 200);
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
  return true;
}

// Gives an element these styles until the animation is cancelled.
function hold(el: Element, styles: Record<string, string>): Animation {
  const holding = own(el).animate(Object.fromEntries(Object.entries(styles).map(([name, value]) => [name, [value, value]])), { duration: 1, fill: "forwards" });
  holding.finish();
  return holding;
}

const areaOf = (el: Element): Area => own(el).getBoundingClientRect();
const inWindow = (): Area => ({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });

// ---------- what to hide ----------
// First the fields. Then every copy that is drawn, whatever its field looks like, by the same rule that takes
// copies out of the text.
function look(): { fields: Element[]; copies: Element[] } {
  const fields = Array.from(elementsIn(document.documentElement, anyShadowRoot)).filter((el) => holdsTyped(el) && isDrawn(el));
  const typed = typedOnPage();
  return { fields, copies: typed.length ? copiesAmong(drawnIn(new Set(fields)), typed) : [] };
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
// What has no box of its own is drawn when what it is in is.
const isDrawn = (el: Element): boolean => own(closestAround(el, hasBox) ?? el).checkVisibility();
const canBeSeen = (el: Element): boolean => own(el).checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
const isSeenIn = (el: Element, area: Area): boolean => canBeSeen(el) && meet(areaOf(el), area) !== null;

// Chrome still paints these when they are cut, and what has no box cannot be.
const canBeCut = (el: Element): boolean => hasBox(el) && !own(el).matches("option, optgroup, legend");
// The page's own style can be stronger, and an open menu is drawn apart from the editor it is in.
const isHidden = (el: Element): boolean => canBeCut(el) && getComputedStyle(el).clipPath === CUT && !own(el).querySelector(":popover-open, :modal");

// ---------- everything drawn, in the order of the page ----------
interface Drawn {
  el: Element;
  text: string;
}
// Words that an element draws without having them inside.
const OWN_WORDS = [
  ["input:is([type=submit], [type=button], [type=reset], [type=image])", "value"],
  ["input, textarea", "placeholder"],
  ["option, optgroup", "label"],
  ["img, input[type=image]", "alt"],
] as const;

function drawnIn(fields: ReadonlySet<Element>): Drawn[] {
  const drawn: Drawn[] = [];
  const known = new Map<Element, boolean>();
  const shows = (el: Element): boolean => {
    let does = known.get(el);
    if (does === undefined) {
      // Without a box of its own it shows where it is, and a list that is closed shows what is chosen in it.
      const around = el instanceof HTMLOptionElement && el.selected ? el.closest("select") : hasBox(el) ? null : parentOf(el);
      does = canBeSeen(el) || (around !== null && shows(around));
      known.set(el, does);
    }
    return does;
  };
  const add = (el: Element, text: string, isShown = shows): void => {
    if (text.trim() && isShown(el)) drawn.push({ el, text });
  };
  // A style can put words into an element that cannot be seen itself, and show only those.
  const addStyled = (el: Element, part: "::before" | "::after"): void => add(el, wordsInStyle(el, part), (n) => own(n).checkVisibility({ checkOpacity: true }) || shows(n));
  const visit = (el: Element): void => {
    if (own(el).localName === OVERLAY_TAG || fields.has(el)) return;
    for (const [which, name] of OWN_WORDS) if (own(el).matches(which) && !(el as HTMLImageElement).naturalWidth) add(el, own(el).getAttribute(name) ?? "");
    if (el instanceof SVGUseElement) add(el, wordsUsed(el));
    addStyled(el, "::before");
    // What is in a text area is not drawn as it is in the HTML.
    if (!(el instanceof HTMLTextAreaElement)) {
      for (const node of childrenAsShown(el)) {
        if (node instanceof Element) visit(node);
        else if (node instanceof Text) add(el, node.data);
      }
    }
    addStyled(el, "::after");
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

function wordsInStyle(el: Element, part: "::before" | "::after"): string {
  const { content, visibility } = getComputedStyle(el, part);
  if (!content.includes('"') || visibility !== "visible") return "";
  return Array.from(content.matchAll(/"((?:[^"\\]|\\.)*)"/gs), ([, words]) => words!.replace(/\\(?:([\da-f]{1,6}) ?|(.))/gis, (_, hex: string | undefined, c: string) => (hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : c))).join("");
}

// A drawing can show a part of itself again, with the words in it, and that part can do the same.
function wordsUsed(el: SVGUseElement, known: readonly Element[] = []): string {
  const part = (el.getRootNode() as Document | ShadowRoot).getElementById(el.href.baseVal.replace(/^#/, ""));
  if (!part || known.includes(part)) return "";
  const words = [part, ...part.querySelectorAll("*")].map((n) => (n instanceof SVGUseElement ? wordsUsed(n, [...known, part]) : ownText(n)));
  return words.join(EDGE);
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

// ---------- where the fields are ----------
// A page can show what was typed in ways that nobody can read from it: a canvas, dots between the digits, a
// second field behind the first. So loupe does not ask how. The place of every filled field is gray in the
// picture, wherever that field can be seen.
interface Places {
  fields: Area[];
  frames: Area[];
  // What has to be hidden as well: a canvas that sticks out of its field, and what would shine through
  // something that lies on top.
  also: Element[];
}
interface Place {
  // The element whose place it is: the field, or what is around one without a size.
  el: Element;
  // The largest box around it that is still about this field and not about the page.
  small: Element;
  // The part of it that is not cut off, and the same with a little room around it.
  seen: Area;
  gray: Area;
  // Nobody can press it now.
  isOff: boolean;
}

const SMALL = { width: 640, height: 200 };
const MORE = 80; // Around a field that is larger than that itself: a line of buttons, or a line of help.
const LEAST = 8; // Less than that is no size.
const ROOM = 2; // For a border, and for what sticks out of a line.

function placesOf(fields: readonly Element[], area: Area, picked: Area): Places {
  const all = Array.from(elementsIn(document.documentElement, anyShadowRoot));
  const modal = openModal();
  const ofFields = fields.filter((el) => canHaveFocus(el) && !isEmpty(el) && !isKept(el)).flatMap((el) => placeOf(el, area, modal) ?? []);
  const ofFrames = all.filter((el) => own(el).matches(FRAMES) && canBeSeen(el)).flatMap((el) => placeOf(el, area, modal) ?? []);
  const also = new Set(all.filter((el) => own(el).matches("canvas") && ofFields.some(({ small, seen }) => isInside(el, small) && meet(areaOf(el), seen))));
  const places = [...ofFields, ...ofFrames];
  // Most pages have nothing on top of a field, and then nothing more is asked.
  const layers = places.length ? all.filter((el) => isLayer(el, places)) : [];
  // For a moment these can be pressed, so that Chrome says what is above them. Nothing is drawn meanwhile. An
  // element that never was cut would come to the front by that style alone.
  const held = layers.length ? places.map(({ el }) => hold(el, { pointerEvents: "auto", ...(getComputedStyle(el).clipPath === "none" ? {} : { clipPath: "none" }) })) : [];
  try {
    const parts = (place: Place): Area[] => {
      // The room around a field takes nothing from the button that touches it, or shares a line with it.
      const holes: Area[] = meet(grow(place.seen, -1), picked) ? [] : [picked];
      for (const { el, isSolid } of coversOf(place, layers)) {
        // What is in a frame cannot be hidden from here, so there only something solid is good enough.
        if (!isSolid && ofFrames.includes(place)) continue;
        if (!isSolid) also.add(place.small);
        holes.push(...(isSolid ? solidPartsOf(el) : [areaOf(el)]).flatMap((part) => meet(part, viewOf(el)) ?? []));
      }
      return without(place.gray, holes);
    };
    return { fields: ofFields.flatMap(parts), frames: ofFrames.flatMap(parts), also: [...also] };
  } finally {
    for (const one of held) one.cancel();
  }
}

// Nobody can type in a field that is invisible, and pages have many: on a tab that is not chosen, in a menu that
// is closed, or to measure how tall another one has to be. One that is only faded out takes focus.
const canHaveFocus = (el: Element): boolean => getComputedStyle(el).visibility === "visible";
const hasSize = ({ width, height }: DOMRect): boolean => width >= LEAST && height >= LEAST;
const boxOf = (el: Element): DOMRect => own(el).getBoundingClientRect();
// Some libraries keep a choice in a field of its own, for the form. Nobody gets to it with the mouse, the
// keyboard or a screen reader, and what is around it is a normal button.
const isKept = (el: Element): boolean => isOutOfReach(el) || (own(el).matches('[aria-hidden="true"][tabindex="-1"]') && !hasSize(boxOf(el)));

function placeOf(field: Element, area: Area, modal: Element | null): Place | null {
  const { width, height } = boxOf(field);
  let el = hasSize(boxOf(field)) ? field : null;
  let small = field;
  for (let n = parentOf(field); n && n !== document.body; n = parentOf(n)) {
    if (!hasBox(n)) continue;
    const box = boxOf(n);
    if (box.width > Math.max(SMALL.width, width + MORE) || box.height > Math.max(SMALL.height, height + MORE)) {
      // A search over the whole page that is closed can keep what was typed. Nothing of it can be seen.
      if (!own(n).checkVisibility({ checkOpacity: true })) return null;
      break;
    }
    small = n;
    const inner = cutTo(n);
    const [isNarrow, isLow] = inner ? [inner.right - inner.left < LEAST, inner.bottom - inner.top < LEAST] : [false, false];
    // In a box that leaves no more than a dot of it, a field has no size either.
    if (isNarrow && isLow) el = null;
    // And one without a size in a part of the page that is folded up is not on it now.
    else if (!el && (isNarrow || isLow)) return null;
    else if (hasSize(box)) el ??= n;
  }
  const view = el && meet(viewOf(el), area);
  const seen = el && view && meet(areaOf(el), view);
  return seen ? { el: el!, small, seen, gray: meet(grow(areaOf(el!), ROOM), view!)!, isOff: isInert(el!) || (modal !== null && !isInside(el!, modal)) } : null;
}

// Where in the window something could be seen that is in the same place as an element.
function viewOf(el: Element): Area {
  let view = inWindow();
  for (let n = boxAround(el); n && n !== "window" && n !== document.body && n !== document.documentElement; n = boxAround(n)) {
    const inner = cutTo(n);
    if (inner) view = meet(view, inner) ?? { left: 0, top: 0, right: 0, bottom: 0 };
  }
  return view;
}

// The inside of a box that cuts off what sticks out, or null when it does not.
function cutTo(el: Element): Area | null {
  const style = getComputedStyle(el) as CSSStyleDeclaration & { overflowClipMargin?: string };
  const cutsAll = /paint|content|strict/.test(style.contain) || style.contentVisibility !== "visible";
  const [across, down] = [style.overflowX, style.overflowY].map((overflow) => cutsAll || overflow !== "visible");
  // Such a margin lets some of it out.
  if (!(el instanceof HTMLElement) || !isBox(style) || !(across || down) || /[1-9]/.test(style.overflowClipMargin ?? "")) return null;
  const { left, top, width, height } = own(el).getBoundingClientRect();
  const { offsetWidth, offsetHeight, clientLeft, clientTop, clientWidth, clientHeight } = own(el);
  const [x, y] = [width / (offsetWidth || 1), height / (offsetHeight || 1)];
  return {
    left: across ? left + clientLeft * x : -Infinity,
    right: across ? left + (clientLeft + clientWidth) * x : Infinity,
    top: down ? top + clientTop * y : -Infinity,
    bottom: down ? top + (clientTop + clientHeight) * y : Infinity,
  };
}

// ---------- what lies on top of a field ----------
interface OnTop {
  el: Element;
  isSolid: boolean;
}

// Something that a page puts over others, in the place of a field, and that has nothing to do with it.
function isLayer(el: Element, places: readonly Place[]): boolean {
  if (getComputedStyle(el).position === "static" || own(el).localName === OVERLAY_TAG || !canBeSeen(el)) return false;
  const box = areaOf(el);
  // Many pages keep an empty box over everything, for messages.
  return places.some((place) => meet(box, place.seen) && !isInside(place.el, el) && !isInside(el, place.small)) && (own(el).childElementCount > 0 || anyShadowRoot(el) !== null || paints(el));
}

function coversOf(place: Place, layers: readonly Element[]): OnTop[] {
  const covers = new Map<Element, OnTop>();
  for (const layer of layers) {
    const both = isLayer(layer, [place]) && meet(areaOf(layer), place.seen);
    if (!both) continue;
    const [x, y] = [(both.left + both.right) / 2, (both.top + both.bottom) / 2];
    const { left, top, right, bottom } = grow(both, -0.5);
    for (const [px, py] of [[x, y], [left, top], [right, top], [left, bottom], [right, bottom]] as const) {
      const cover = coverAt(place, px, py);
      if (cover) covers.set(cover.el, cover);
    }
  }
  return [...covers.values()];
}

function coverAt(place: Place, x: number, y: number): OnTop | null {
  const above = aboveAt(place, x, y);
  const solid = above.filter((el) => isSolid(el, place.el)).at(-1);
  const el = solid ?? above.filter(paints).at(-1);
  return el ? { el, isSolid: el === solid } : null;
}

// What Chrome says is above it at this point, from the top down. Nothing when nobody can tell.
function aboveAt({ el, small, isOff }: Place, x: number, y: number): Element[] {
  const above: Element[] = [];
  for (const n of stackAt(x, y)) {
    if (n === el) return above;
    if (isInside(el, n)) return isOff ? above.filter((one) => isAhead(one, el)) : [];
    if (own(n).localName === OVERLAY_TAG || isInside(n, small) || isLikeIt(n, el)) continue;
    above.push(n);
  }
  return [];
}

// In the same place and about as tall: that is what shows the field, wherever it is in the HTML.
const isLikeIt = (el: Element, field: Element): boolean => isWithin(areaOf(el), grow(areaOf(field), LEAST)) && boxOf(el).height * 2 > boxOf(field).height;

function* stackAt(x: number, y: number, root: Document | ShadowRoot = document): Generator<Element> {
  for (const el of new Set(root.elementsFromPoint(x, y))) {
    const inner = anyShadowRoot(el);
    if (inner) yield* stackAt(x, y, inner);
    yield el;
  }
}

// Nobody can press what is switched off, so for that Chrome does not say what is above it. Its styles do.
function isAhead(el: Element, field: Element): boolean {
  const layer = layerOf(el, field);
  if (!layer) return false;
  if (own(layer).matches(":modal, :popover-open")) return true;
  const [level, other] = [layer, layerOf(field, el)].map((one) => (one && Number.parseInt(getComputedStyle(one).zIndex, 10)) || 0) as [number, number];
  return level > other || (level === other && field.compareDocumentPosition(layer) === Node.DOCUMENT_POSITION_FOLLOWING);
}

// The outermost thing around an element that is placed by itself and is not around the other one too.
function layerOf(el: Element, other: Element): Element | null {
  let layer: Element | null = null;
  for (let n: Element | null = el; n && !isInside(other, n); n = parentOf(n)) if (getComputedStyle(n).position !== "static") layer = n;
  return layer;
}

// True when nothing at all can be seen through it. Only then does it leave what is under it alone.
function isSolid(el: Element, field: Element): boolean {
  if (alphaOf(getComputedStyle(el).backgroundColor) < 1 || getComputedStyle(el).backgroundClip !== "border-box") return false;
  for (let n: Element | null = el; n && !isInside(field, n); n = parentOf(n)) {
    const { opacity, filter, maskImage, clipPath, mixBlendMode, rotate, transform } = getComputedStyle(n);
    if (opacity !== "1" || mixBlendMode !== "normal" || [filter, maskImage, clipPath, rotate].some((value) => value !== "none") || !/^(none|matrix\([^,]+, 0, 0,.*)$/.test(transform)) return false;
  }
  return true;
}
const alphaOf = (color: string): number => Number(/^rgba\(.*, ([\d.e-]+)\)$/.exec(color)?.[1] ?? /\/ ([\d.e-]+)\)$/.exec(color)?.[1] ?? 1);

// Whether an element draws something itself. A color over the whole window only dims what is behind it.
function paints(el: Element): boolean {
  if (own(el).matches(PICTURES) || ownText(el)) return true;
  const { backgroundColor, backgroundImage, backdropFilter } = getComputedStyle(el);
  return !isWithin(inWindow(), areaOf(el)) && (alphaOf(backgroundColor) > 0 || backgroundImage !== "none" || backdropFilter !== "none");
}

// Behind a rounded corner the page still shows.
function solidPartsOf(el: Element): Area[] {
  const { left, top, right, bottom } = areaOf(el);
  const { borderTopLeftRadius, borderTopRightRadius, borderBottomLeftRadius, borderBottomRightRadius } = getComputedStyle(el);
  const half = Math.min(right - left, bottom - top) / 2;
  const radius = Math.max(...[borderTopLeftRadius, borderTopRightRadius, borderBottomLeftRadius, borderBottomRightRadius].map((r) => Math.min(half, r.includes("%") ? half : Number.parseFloat(r))));
  // Every rectangle with its corners on the curves is inside. A few of them are nearly all of it.
  return (radius ? [0, 1, 2, 3, 4, 5, 6] : [0]).map((step) => {
    const [x, y] = [radius * (1 - Math.cos((step * Math.PI) / 12)), radius * (1 - Math.sin((step * Math.PI) / 12))];
    return { left: left + x, top: top + y, right: right - x, bottom: bottom - y };
  });
}
