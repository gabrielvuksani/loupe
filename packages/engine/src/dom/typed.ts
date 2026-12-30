import { anyShadowRoot, elementsIn, OVERLAY_TAG, own } from "./selector";

// What people typed stays on the page. This is the one place that knows which fields hold it, and how to find
// the copies a page makes of it. The text, the HTML and the names go by that. A picture only asks if there is any.

// Fields for text, dates, numbers and files. What a checkbox, a slider or a color field holds is not
// text, and a button's words are the page's.
export const TYPED_FIELD =
  "textarea, input:not([type=submit], [type=button], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color])";
export const TYPED = `${TYPED_FIELD}, [contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]`;

// One or two letters are in nearly every word.
const FEWEST_LETTERS = 3;
// Between two pieces of text. Nothing a page writes holds this character.
export const EDGE = "\0";
// Editors put the last one in an empty line.
const SPACES = /[\s\0\u200b]+/g;
const SPACE = /[\s\0\u200b]/;
const squeeze = (text: string): string => text.replace(SPACES, "").toUpperCase();

// What somebody typed on a page, read from the page itself in one go.
export interface Typed {
  // All of it that is long enough to look for, without its spaces.
  words: readonly string[];
  // Everything that is in an editor. Only the page can say so: the editor can be in a shadow root around its words,
  // and a copy of them has none.
  inside: ReadonlySet<Node>;
}

function wordsOfField(field: HTMLInputElement): string[] {
  const { files, value } = field;
  return files ? Array.from(files, (f) => f.name) : [value ?? ""];
}

const NOT_WORDS = `script, style, template, ${OVERLAY_TAG}`;

// An editor holds what it shows: in a slot that is what was put there, and in a component what its shadow root has.
// A page can repeat such a part alone, so each one counts by itself too. Adds everything in it to `inside`.
function wordsOfEditor(editor: Element, inside: Set<Node>): string[] {
  const words: string[] = [];
  const read = (node: Node): string => {
    if (node !== editor) inside.add(node);
    if (node instanceof Text) return node.data;
    if (!(node instanceof Element) || own(node).matches(NOT_WORDS)) return "";
    const root = anyShadowRoot(node);
    const put = node instanceof HTMLSlotElement ? node.assignedNodes() : [];
    const isElsewhere = root !== null || put.length > 0;
    const shown = Array.from(root?.childNodes ?? (isElsewhere ? put : own(node).childNodes), read).join("");
    const isEditor = own(node).matches(TYPED);
    if (isElsewhere || isEditor) words.push(shown);
    if (isEditor) words.push(own(node).textContent ?? "");
    // What it has and does not show is in the editor as well.
    if (isElsewhere) for (const child of own(node).childNodes) if (!inside.has(child)) read(child);
    return shown;
  };
  read(editor);
  return words;
}

// Some libraries keep a choice in a text field of its own, for the form. What is in it is the site's.
const isOutOfReach = (field: Element): boolean =>
  own(field).matches('[aria-hidden="true"]') && Number.parseInt(own(field).getAttribute("tabindex") ?? "", 10) < 0 && getComputedStyle(field).pointerEvents === "none";

export function typedOnPage(): Typed {
  const found = new Set<string>();
  const inside = new Set<Node>();
  for (const el of elementsIn(document.documentElement, anyShadowRoot)) {
    // One in another editor was read with that.
    if (!own(el).matches(TYPED) || (inside.has(el) && !own(el).matches(TYPED_FIELD))) continue;
    const words = own(el).matches(TYPED_FIELD) ? wordsOfField(el as HTMLInputElement) : wordsOfEditor(el, inside);
    if (!own(el).matches("[type=hidden]") && !isOutOfReach(el)) for (const text of words) found.add(squeeze(text));
  }
  return { words: [...found].filter((letters) => letters.length >= FEWEST_LETTERS), inside };
}

// ---------- whether anything is typed at all ----------
// Also what is an editor for another reason than that attribute, like a page that is one as a whole. What is in
// the head of that is not typed.
const EDITOR = `:is(${TYPED}, :read-write):not(input, textarea, html, head, head *)`;
// Editors make these for a line without words.
const EMPTY_LINE = "p, div, span, br";

// This rule has an end: a field that holds something counts, wherever it is and whether it can be seen or not. Half
// a date has no value yet, and a password that Chrome filled in keeps its value from scripts.
export function isAnythingTyped(): boolean {
  for (const el of elementsIn(document.documentElement, anyShadowRoot)) {
    if (own(el).matches(TYPED_FIELD)) {
      const { value, validity } = el as HTMLInputElement;
      if ((value !== "" || validity.badInput || own(el).matches(":autofill")) && !own(el).matches("[type=hidden]") && !isOutOfReach(el) && !isToMeasure(el)) return true;
    } else if (takesTyping(el) || (own(el).matches(EDITOR) && !isBlank(el))) return true;
  }
  return false;
}

// A text area that grows with its text has a second one to measure with. That one is never empty, and what is in
// it is in the first one too, or is the site's.
const isToMeasure = (field: Element): boolean => own(field).matches('textarea[aria-hidden="true"]') && getComputedStyle(field).visibility === "hidden";

// Chrome tells this kind of editor what is typed and leaves the rest to it, so nobody can say what it holds.
const takesTyping = (el: Element): boolean => Boolean((own(el) as { editContext?: unknown }).editContext);

// Nothing in it but empty lines. Anything else, like a picture or a list, can show something.
function isBlank(editor: Element): boolean {
  if (squeeze(own(editor).textContent ?? "")) return false;
  return Array.from(elementsIn(editor, anyShadowRoot)).every((el) => (el === editor || own(el).matches(EMPTY_LINE)) && !anyShadowRoot(el));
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
  if (!found) codes.set(typed, (found = typed.filter((letters) => /[^\p{L}\p{M}]/u.test(letters))));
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
    if (own(live).matches(TYPED) || (live === el && inside.has(el))) fields.push(its as Element);
  } while (these.nextNode() && those.nextNode());
  for (const field of fields) {
    own(field).removeAttribute("value");
    own(field).replaceChildren();
  }
  for (const part of typed) part.remove();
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
        const style = getComputedStyle(live);
        if (style.display === "none") continue;
        const [before, after] = own(live).localName === "br" ? [true, true] : roomAround(style);
        if (before) pieces.push(" ");
        read(node);
        if (after) pieces.push(" ");
      }
    }
  };
  read(el);
  return pieces.join("");
}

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
