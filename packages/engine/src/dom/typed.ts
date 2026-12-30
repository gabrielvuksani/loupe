import { anyShadowRoot, elementsIn } from "./selector";

// What people typed stays on the page. This is the one place that knows which fields hold it, and that
// takes out the copies a page makes of it.

// Fields for text, dates, numbers and files. What a checkbox, a slider or a color field holds is not
// text, and a button's words are the page's.
export const TYPED_FIELD =
  "textarea, input:not([type=submit], [type=button], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color])";
export const TYPED = `${TYPED_FIELD}, [contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]`;

// One or two letters are in nearly every word.
const FEWEST_LETTERS = 3;
// The site's own names for its elements. loupe and the agent find them by these.
const SITE_NAMES = new Set(["id", "class", "name", "type", "role", "for", "data-testid", "data-test", "data-cy"]);
// Between two pieces of text. Nothing a page writes holds this character.
const EDGE = "\0";
// Editors put the last one in an empty line.
const SPACE = /[\s\0\u200b]/;

// What a field or an editor holds. Only a field says it in its value: a list item has one too, and that
// is its number.
export function typedIn(el: Element): string[] {
  if (!el.matches(TYPED_FIELD)) return [el.textContent ?? ""];
  const { files, value } = el as HTMLInputElement;
  return files ? Array.from(files, (f) => f.name) : [value ?? ""];
}

// Everything typed on this page that is long enough to look for, without its spaces.
export function typedOnPage(): string[] {
  const found = new Set<string>();
  for (const el of elementsIn(document.documentElement, anyShadowRoot)) {
    if (!el.matches(TYPED) || el.matches("[type=hidden]")) continue;
    for (const text of typedIn(el)) found.add(squeeze(text).letters);
  }
  return [...found].filter((letters) => letters.length >= FEWEST_LETTERS);
}

export function withoutCopies(text: string, typed: readonly string[]): string {
  let out = text;
  for (const [start, end] of copiesIn(text, typed)) out = out.slice(0, start) + out.slice(end);
  return out;
}

// Takes them out of every text and attribute in a copy of some of the page. A copy can be spread over
// several elements, so the text is searched as a whole.
export function removeCopies(root: Element, typed: readonly string[]): void {
  if (!typed.length) return;
  const nodes: Text[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const found = copiesIn(nodes.map((n) => n.data).join(EDGE), typed);
  let at = 0;
  for (const node of nodes) {
    const [start, end] = [at, at + node.data.length];
    at = end + EDGE.length;
    for (const [from, to] of found) {
      if (from < end && to > start) node.data = node.data.slice(0, Math.max(0, from - start)) + node.data.slice(Math.min(end, to) - start);
    }
  }
  for (const el of [root, ...root.querySelectorAll("*")]) {
    // Asked by name, because a form answers "attributes" with its field of that name.
    for (const name of el.getAttributeNames()) {
      if (!SITE_NAMES.has(name)) el.setAttribute(name, withoutCopies(el.getAttribute(name)!, typed));
    }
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

const LETTER = /[\p{L}\p{N}]/u;
// These are written without a space between two words.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const isWord = (c: string): boolean => LETTER.test(c) && !UNSPACED.test(c);

// Where a text holds whole copies, the last one first. "art" is not in "Start".
function copiesIn(text: string, typed: readonly string[]): Array<[number, number]> {
  if (!typed.length || text.length < FEWEST_LETTERS) return [];
  const readings = readingsOf(text);
  if (readings.length > MOST_READINGS) return [[0, text.length]];
  const found: Array<[number, number]> = [];
  for (const { text: read, from, to } of readings) {
    const { letters, at } = squeeze(read);
    const cutsWord = (i: number): boolean => i > 0 && i < at.length && at[i]! - at[i - 1]! < 2 && isWord(read[at[i - 1]!]!) && isWord(read[at[i]!]!);
    for (const wanted of typed) {
      for (let i = letters.indexOf(wanted); i >= 0; i = letters.indexOf(wanted, i + 1)) {
        const end = i + wanted.length;
        if (!cutsWord(i) && !cutsWord(end)) found.push([from[at[i]!]!, to[at[end - 1]!]!]);
      }
    }
  }
  // Two that overlap are one.
  const apart: Array<[number, number]> = [];
  for (const [start, end] of found.sort((a, b) => a[0] - b[0])) {
    const before = apart[0];
    if (before && start <= before[1]) before[1] = Math.max(before[1], end);
    else apart.unshift([start, end]);
  }
  return apart;
}

// Without its spaces and all in capitals, and where each letter was.
function squeeze(text: string): { letters: string; at: number[] } {
  const at: number[] = [];
  let letters = "";
  for (let i = 0; i < text.length; i++) {
    if (SPACE.test(text[i]!)) continue;
    const capital = text[i]!.toUpperCase();
    letters += capital;
    // The capital of one letter can be two.
    for (let n = 0; n < capital.length; n++) at.push(i);
  }
  return { letters, at };
}
