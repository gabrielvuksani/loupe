import { anyShadowRoot, elementsIn, OVERLAY_TAG, own } from "./selector";

// What people typed stays on the page. This is the one place that knows what takes typing, what is in there, and how
// to find the copies a page makes of it. The text, the HTML, the names and the picture all go by that.

// ---------- what takes typing ----------
// Fields for text, dates, numbers and files. What a checkbox, a slider or a color field holds is not
// text, and a button's words are the page's.
const FIELD =
  "textarea, input:not([type=submit], [type=button], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color])";
export const isField = (el: Element): el is HTMLInputElement => own(el).matches(FIELD);

// Everything else that Chrome lets a person write in, whatever the reason: an attribute on it or around it, or a page
// that is an editor as a whole. What is in the head of that is not typed. Or Chrome only tells the page what is
// typed, and the page draws it.
const EDITOR = ":read-write:not(input, textarea, html, head, head *)";
const contextOf = (el: Element): { text?: string } | undefined => (own(el) as { editContext?: { text?: string } | null }).editContext ?? undefined;
const isEditor = (el: Element): boolean => own(el).matches(EDITOR) || contextOf(el) !== undefined;

// Some libraries keep a choice in a text field of its own, for the form. What is in it is the site's.
const isOutOfReach = (field: Element): boolean =>
  own(field).matches('[aria-hidden="true"]') && Number.parseInt(own(field).getAttribute("tabindex") ?? "", 10) < 0 && getComputedStyle(field).pointerEvents === "none";
// A text area that grows with its text has a second one to measure with. That one is never empty, and what is in
// it is in the first one too, or is the site's.
const isToMeasure = (field: Element): boolean => own(field).matches('textarea[aria-hidden="true"]') && getComputedStyle(field).visibility === "hidden";
const isKeptByTheSite = (field: Element): boolean => own(field).matches("[type=hidden]") || isOutOfReach(field) || isToMeasure(field);

// One or two letters are in nearly every word.
const FEWEST_LETTERS = 3;
// Between two pieces of text. Nothing a page writes holds this character.
export const EDGE = "\0";
// Editors put the last one in an empty line.
const SPACES = /[\s\0\u200b]+/g;
const SPACE = /[\s\0\u200b]/;
const squeeze = (text: string): string => text.replace(SPACES, "").toUpperCase();

// ---------- what is in there ----------
// What somebody typed on a page, read from the page itself in one go.
export interface Typed {
  // Whether there is anything at all. Every doubt means yes. A picture waits then, and only then a name is cleaned.
  isAny: boolean;
  // All of it that is long enough to look for, without its spaces.
  words: readonly string[];
  // Everything that is in an editor. Only the page can say so: the editor can be in a shadow root around its words,
  // and a copy of them has none.
  inside: ReadonlySet<Node>;
}

export function typedOnPage(): Typed {
  const words = new Set<string>();
  const inside = new Set<Node>();
  let isAny = false;
  // A page can repeat all of it, or one line, with what the site put in there and without. What is only the site's
  // stays, and so does a line that is one plain word or only signs: the page needs those itself.
  const add = (text: string): void => {
    for (const [i, part] of [text, ...text.split("\n")].entries()) {
      const byHand = part.replace(OF_SITE, "");
      if (!squeeze(byHand)) continue;
      for (const one of [unmarked(part), byHand]) if (i === 0 || (LETTER.test(one) && isMoreThanLetters(one))) words.add(squeeze(one));
    }
  };
  for (const el of elementsIn(document.documentElement, anyShadowRoot)) {
    if (isField(el)) {
      if (isKeptByTheSite(el)) continue;
      const { value, files, validity } = el;
      // One that holds something counts, wherever it is and whether it can be seen or not. Half a date has no value yet, and a password that Chrome filled in keeps its value from scripts.
      isAny ||= value !== "" || validity.badInput || own(el).matches(":autofill");
      for (const text of files ? Array.from(files, ({ name }) => name) : [value ?? ""]) add(unmarked(text));
    } else if (!inside.has(el) && isEditor(el)) {
      // What is in it was read with it, so this is the outermost one.
      isAny = readEditor(el, inside, add) || isAny;
    }
  }
  return { isAny: isAny || words.size > 0, words: [...words].filter((letters) => letters.length >= FEWEST_LETTERS), inside };
}

// Editors put these between letters, and nobody sees them.
const NO_WIDTH = /[\0\u200b\ufeff]+/g;
const isMoreThanLetters = (text: string): boolean => /[^\p{L}\p{M}]/u.test(text.replace(NO_WIDTH, "").trim());

const NOT_WORDS = `script, style, template, ${OVERLAY_TAG}`;
// Editors make these for a line without words. Anything else can show something, like a picture or a list.
const EMPTY_LINE = "p, div, span, br, slot";

// Nobody can say which of these a page repeats somewhere else: the text with what a component in it draws, or with
// what was written into that component.
type Readings = readonly [drawn: string, written: string];
const alike = (text: string): Readings => [text, text];

// What the site put into an editor and nobody can edit, like "Copy code" above a piece of code or a hint in an empty
// one, has these around each line of it. They are taken out of whatever the page itself holds.
const unmarked = (text: string): string => text.replace(/[\x01\x02]/g, "");
const OF_SITE = /\x01[^\x02]*\x02/g;
const markedAsOfSite = (text: string): string => text.replace(/[^\n]+/g, "\x01$&\x02");
const FIXED = '[contenteditable="false" i]';
const EDITABLE = '[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]';

// Reads an editor as it is shown, through slots and shadow roots, and what is in it and not shown. There is a new line
// wherever the page shows one, or room between two pieces. Adds everything in it to `inside`, and gives back whether
// it can show something without words.
function readEditor(editor: Element, inside: Set<Node>, add: (text: string) => void): boolean {
  let showsMore = false;
  let isOfSite = false;
  // What is in a component is there twice, where it was written and in the slot that shows it.
  const known = new Map<Node, Readings>();
  const read = (node: Node): Readings => {
    if (!known.has(node)) known.set(node, readOnce(node));
    return known.get(node)!;
  };
  const all = (nodes: Iterable<Node>): Readings => {
    const parts = Array.from(nodes, (node) => ({ readings: read(node), apart: node instanceof Element ? standsApart(node) : [false, false] }));
    const join = (i: 0 | 1): string => parts.map(({ readings, apart: [before, after] }) => (before ? "\n" : "") + readings[i] + (after ? "\n" : "")).join("");
    return [join(0), join(1)];
  };
  // A page can repeat a part alone that comes from somewhere else, or that is an editor of its own.
  const alone = (part: Readings): Readings => (part.forEach((text) => add(text)), part);
  const readOnce = (node: Node): Readings => {
    if (node instanceof Text) {
      const text = unmarked(node.data);
      if (isOfSite && squeeze(text)) showsMore = true;
      return alike(isOfSite ? markedAsOfSite(text) : text);
    }
    if (!(node instanceof Element) || own(node).matches(NOT_WORDS)) return alike("");
    const context = contextOf(node);
    // Nobody can say what such a page draws, or where.
    if (context) add(unmarked(context.text ?? ""));
    if (context || (node !== editor && !own(node).matches(EMPTY_LINE))) showsMore = true;
    const isItsOwn = node === editor || own(node).matches(EDITABLE);
    const around = isOfSite;
    isOfSite = !isItsOwn && (around || own(node).matches(FIXED));
    const root = anyShadowRoot(node);
    const put = node instanceof HTMLSlotElement ? node.assignedNodes() : [];
    let found = put.length ? alone(all(put)) : all(own(node).childNodes);
    if (root) found = [alone(all(root.childNodes))[0], alone(found)[1]];
    isOfSite = around;
    return isItsOwn ? alone(found) : found;
  };
  read(editor);
  for (const node of known.keys()) if (node !== editor) inside.add(node);
  return showsMore;
}

// Where a text holds whole copies, the first one first. "art" is not in "Start".
export function copiesIn(text: string, typed: readonly string[]): Array<[number, number]> {
  const quick = squeeze(text);
  const here = typed.filter((wanted) => quick.includes(wanted));
  if (!here.length) return [];
  // Where in the text each of those letters is. The capital of one letter can be two.
  const at: number[] = [];
  let letters = "";
  let i = 0;
  for (const letter of text) {
    if (!SPACE.test(letter)) {
      const capital = letter.toUpperCase();
      letters += capital;
      for (let n = 0; n < capital.length; n++) at.push(i + Math.min(n, letter.length - 1));
    }
    i += letter.length;
  }
  const cutsWord = (i: number): boolean => i > 0 && i < at.length && at[i]! - at[i - 1]! < 2 && isWord(text[at[i - 1]!]!) && isWord(text[at[i]!]!);
  const found: Array<[number, number]> = [];
  for (const wanted of here) {
    for (let i = letters.indexOf(wanted); i >= 0; i = letters.indexOf(wanted, i + 1)) {
      const end = i + wanted.length;
      if (!cutsWord(i) && !cutsWord(end)) found.push([at[i]!, at[end - 1]! + 1]);
    }
  }
  return apart(found);
}

const LETTER = /[\p{L}\p{N}]/u;
// These are written without a space between two words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const isWord = (c: string): boolean => LETTER.test(c) && !UNSPACED.test(c);

// In order, and two that overlap are one.
function apart(ranges: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const before = out.at(-1);
    if (before && start <= before[1]) before[1] = Math.max(before[1], end);
    else out.push([start, end]);
  }
  return out;
}

// ---------- taking copies out of what leaves the page ----------
export const withoutCopies = (text: string, typed: readonly string[]): string => cut(text, 0, writtenCopiesIn(text, typed));

// The same for texts that follow each other. A copy can be spread over several, so they are searched as a whole.
export function withoutCopiesAcross(texts: readonly string[], typed: readonly string[]): string[] {
  const found = writtenCopiesIn(texts.join(EDGE), typed);
  let at = 0;
  return texts.map((text) => {
    const left = cut(text, at, found);
    at += text.length + EDGE.length;
    return left;
  });
}

// `start` is where this text begins in the one the ranges are about.
function cut(text: string, start: number, ranges: ReadonlyArray<[number, number]>): string {
  let out = "";
  let at = 0;
  for (const [from, to] of ranges) {
    if (to <= start || from >= start + text.length) continue;
    out += text.slice(at, Math.max(at, from - start));
    at = Math.min(text.length, to - start);
  }
  return out + text.slice(at);
}

// A site's names for its elements are plain words, like "save", and so is much of what people type. Those
// stay, because loupe and the agent find things by them. Codes, addresses, numbers and most passwords are
// more than letters.
const codes = new WeakMap<readonly string[], string[]>();
function codesIn(typed: readonly string[]): string[] {
  // Sorted out once for each look at the page, and asked for every name on it.
  let found = codes.get(typed);
  if (!found) codes.set(typed, (found = typed.filter(isMoreThanLetters)));
  return found;
}
export const withoutCodes = (text: string, typed: readonly string[]): string => withoutCopies(text, codesIn(typed));
export const holdsCode = (text: string, typed: readonly string[]): boolean => withoutCodes(text, typed) !== text;

// The path of an address is a name the site gave, and what comes after it can be a search. Which site this is
// stays, also when somebody typed it.
export function cleanAddress(address: string, typed: readonly string[]): string {
  const site = address.startsWith(location.origin) ? location.origin.length : 0;
  const found = writtenCopiesIn(address, codesIn(typed)).map(([from, to]): [number, number] => [Math.max(from, site), Math.max(to, site)]);
  const left = cut(address, 0, found);
  const [path] = /^[^?#]*/.exec(left)!;
  return path + withoutCopies(left.slice(path.length), typed);
}

const ALWAYS_THE_SITES = new Set(["class", "type"]);
const NAMES = new Set(
  `id name for role slot part list form popovertarget commandfor headers itemprop data-testid data-test data-cy data-source data-inspector-relative-path
   aria-labelledby aria-describedby aria-controls aria-owns aria-details aria-flowto aria-activedescendant aria-errormessage`.split(/\s+/),
);
const ADDRESSES = new Set(["href", "xlink:href", "src", "action", "formaction", "poster", "cite", "data"]);

export function cleanAttribute(name: string, value: string, typed: readonly string[]): string {
  if (ALWAYS_THE_SITES.has(name)) return value;
  if (NAMES.has(name)) return withoutCodes(value, typed);
  return ADDRESSES.has(name) ? cleanAddress(value, typed) : withoutCopies(value, typed);
}

// What each element in such a copy is a copy of. A copy has no styles, so it cannot say how it is shown.
const originals = new WeakMap<Element, Element>();

// A copy of an element, in a document with no window, so nothing in it runs or loads. The fields in it are
// empty, and what nobody sees is left out. What is typed is asked of each piece on the page, and never of the copy.
export function copyWithoutFields(el: Element, { inside }: Typed): Element {
  const copy = document.implementation.createHTMLDocument("").importNode(el, true);
  const [these, those] = [el, copy].map((root) => document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)) as [TreeWalker, TreeWalker];
  const fields: Element[] = [];
  const typed: ChildNode[] = [];
  do {
    const [live, its] = [these.currentNode, those.currentNode as Element | Text];
    if (live !== el && inside.has(live)) typed.push(its);
    if (!(live instanceof Element)) continue;
    originals.set(its as Element, live);
    if (isField(live)) fields.push(its as Element);
  } while (these.nextNode() && those.nextNode());
  for (const field of fields) {
    own(field).removeAttribute("value");
    own(field).replaceChildren();
  }
  for (const part of typed) own(part).remove();
  for (const other of own(copy).querySelectorAll(NOT_WORDS)) other.remove();
  for (const comment of nodesIn(copy, NodeFilter.SHOW_COMMENT)) comment.remove();
  return copy;
}

function nodesIn<T extends CharacterData>(root: Element, what: number): T[] {
  const nodes: T[] = [];
  const walker = document.createTreeWalker(root, what);
  while (walker.nextNode()) nodes.push(walker.currentNode as T);
  return nodes;
}

// The text of an element or of such a copy, up to about this many letters, with a space wherever the page shows
// another line, another box or room between two pieces. A piece that is not shown is left out.
export function textOf(el: Element, most = Infinity): string {
  const pieces: string[] = [];
  let letters = 0;
  const read = (within: Element): void => {
    for (const node of own(within).childNodes) {
      if (letters >= most) return;
      if (node instanceof Text) {
        pieces.push(node.data);
        letters += node.data.trim().length;
      } else if (node instanceof Element) {
        const live = originals.get(node) ?? node;
        if (getComputedStyle(live).display === "none") continue;
        const [before, after] = standsApart(live);
        if (before) pieces.push(" ");
        read(node);
        if (after) pieces.push(" ");
      }
    }
  };
  read(el);
  return pieces.join("");
}

const standsApart = (el: Element): readonly [boolean, boolean] => (own(el).localName === "br" ? [true, true] : roomAround(getComputedStyle(el)));

// Nearly as wide as a space. Less than that only moves a sign or a letter a little.
const LEAST_ROOM_EM = 0.2;

// Whether something shown like this stands apart from what is before it, and from what is after it. A tag does not
// say so: a style can put blocks on one line, and the items of a row next to each other. On a line, only a margin
// makes room around a piece: padding is inside it, as in a word with a highlighted part. Each letter of a word can
// have a box too, and without any room at its sides that is still one word.
function roomAround(style: CSSStyleDeclaration): [boolean, boolean] {
  const { display, fontSize, marginInlineStart, marginInlineEnd, borderInlineStartWidth, borderInlineEndWidth, paddingInlineStart, paddingInlineEnd } = style;
  const sum = (...widths: string[]): number => widths.reduce((all, width) => all + (Number.parseFloat(width) || 0), 0);
  if (display === "inline") {
    // Letters can be without a size, and then no margin at all would be enough.
    const isRoom = (margin: number): boolean => margin > 0 && margin >= Number.parseFloat(fontSize) * LEAST_ROOM_EM;
    return [isRoom(sum(marginInlineStart)), isRoom(sum(marginInlineEnd))];
  }
  if (display.startsWith("inline-")) return [sum(marginInlineStart, borderInlineStartWidth, paddingInlineStart) > 0, sum(marginInlineEnd, borderInlineEndWidth, paddingInlineEnd) > 0];
  const isBlock = !/^(contents|ruby|math)$/.test(display);
  return [isBlock, isBlock];
}

// Takes them out of every text and attribute in such a copy.
export function removeCopies(root: Element, typed: readonly string[]): void {
  if (!typed.length) return;
  const nodes = nodesIn<Text>(root, NodeFilter.SHOW_TEXT);
  const left = withoutCopiesAcross(nodes.map((n) => n.data), typed);
  nodes.forEach((node, i) => (node.data = left[i]!));
  for (const el of [root, ...own(root).querySelectorAll("*")]) {
    for (const attribute of own(el).attributes) attribute.value = cleanAttribute(attribute.name, attribute.value, typed);
  }
}

// A text, and where in the original each of its characters starts and ends.
interface Reading {
  text: string;
  from: number[];
  to: number[];
}

// The ways a page writes text into an address or into data: percent codes, the same with a + for a space,
// and the escapes of JSON. These are all of them. A copy in any other form is not found.
const PERCENT = "%[0-7][\\da-f]|%[cd][\\da-f]%[89ab][\\da-f]|%e[\\da-f](?:%[89ab][\\da-f]){2}|%f[0-7](?:%[89ab][\\da-f]){3}";
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
const fromPercent = (code: string): string => (code === "+" ? " " : utf8.decode(Uint8Array.from(code.slice(1).split("%"), (hex) => Number.parseInt(hex, 16))));
const fromJson = (code: string): string => (code[1] === "u" ? String.fromCharCode(Number.parseInt(code.slice(2), 16)) : /["\\/]/.test(code[1]!) ? code[1]! : " ");
const WAYS: ReadonlyArray<[RegExp, (code: string) => string]> = [
  [new RegExp(PERCENT, "gi"), fromPercent],
  [new RegExp(`\\+|${PERCENT}`, "gi"), fromPercent],
  [/\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/g, fromJson],
];
// Normal pages have fewer than ten. One that has more is hiding something.
const MOST_READINGS = 50;

// Copies in the text as it is written, and as it reads once it is decoded.
function writtenCopiesIn(text: string, typed: readonly string[]): Array<[number, number]> {
  if (!typed.length || text.length < FEWEST_LETTERS) return [];
  const readings = readingsOf(text);
  if (readings.length > MOST_READINGS) return [[0, text.length]];
  return apart(readings.flatMap(({ text: read, from, to }) => copiesIn(read, typed).map(([start, end]): [number, number] => [from[start]!, to[end - 1]!])));
}

// The text as it is written, and as it reads once it is decoded, also when one way is inside another. A
// code that is broken or cut off stays as it is written.
function readingsOf(text: string): Reading[] {
  const all: Reading[] = [{ text, from: Array.from(text.split(""), (_, i) => i), to: Array.from(text.split(""), (_, i) => i + 1) }];
  const known = new Set([text]);
  for (const reading of all) {
    for (const [codes, meaning] of WAYS) {
      const next = decoded(reading, codes, meaning);
      if (known.has(next.text)) continue;
      known.add(next.text);
      all.push(next);
    }
    if (all.length > MOST_READINGS) break;
  }
  return all;
}

function decoded({ text, from, to }: Reading, codes: RegExp, meaning: (code: string) => string): Reading {
  const out: Reading = { text: "", from: [], to: [] };
  let at = 0;
  const keep = (end: number): void => {
    out.text += text.slice(at, end);
    for (; at < end; at++) out.from.push(from[at]!), out.to.push(to[at]!);
  };
  for (const { index, 0: code } of text.matchAll(codes)) {
    keep(index);
    at += code.length;
    const plain = meaning(code);
    out.text += plain;
    for (let i = 0; i < plain.length; i++) out.from.push(from[index]!), out.to.push(to[at - 1]!);
  }
  keep(text.length);
  return out;
}
