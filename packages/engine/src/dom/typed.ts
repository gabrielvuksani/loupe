import { elementsIn } from "./selector";

// What people typed stays on the page. This is the one place that knows which fields hold it, and that
// takes out the copies a page makes of it.

// Fields for text, dates, numbers and files. What a checkbox, a slider or a color field holds is not
// text, and a button's words are the page's.
export const TYPED_FIELD =
  "textarea, input:not([type=submit], [type=button], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color])";
export const TYPED = `${TYPED_FIELD}, [contenteditable]:not([contenteditable="false"])`;

// One or two letters are in nearly every word.
const FEWEST_LETTERS = 3;
// The site's own names for its elements. loupe and the agent find them by these.
const SITE_NAMES = new Set(["id", "class", "name", "type", "role", "for", "data-testid", "data-test", "data-cy"]);
// Between two pieces of text. Nothing a page writes holds this character.
const EDGE = "\0";
// A copy can have other spaces and line breaks, or be part of an address or of data.
const GAP = /(?:[\s\0+]|%20|%0[ad]|\\[nrt])+/gi;

export interface Typed {
  field: Element;
  text: string;
  // How a copy of it reads without its spaces, as it is and as part of an address.
  letters: string[];
}

export function typedOnPage(): Typed[] {
  return Array.from(elementsIn(document.documentElement)).flatMap((field) => {
    if (!field.matches(TYPED) || field.matches("[type=hidden]")) return [];
    const { files, value } = field as HTMLInputElement;
    const texts = files ? Array.from(files, (f) => f.name) : [value ?? field.textContent ?? ""];
    return texts
      .map((text) => text.trim())
      .filter((text) => text.length >= FEWEST_LETTERS)
      .map((text) => ({ field, text, letters: [text, inAddress(text)].map((t) => squeeze(t).letters).filter(Boolean) }));
  });
}

function inAddress(text: string): string {
  try {
    return encodeURIComponent(text);
  } catch {
    return ""; // half of a character
  }
}

// For a finding on a page, which can quote an attribute of its element. A person can type any ordinary
// word into a search box, and the page has to keep its own. So this counts only what an attribute holds
// and nothing else, or what is beside the field.
export function copiedBy(el: Element, typed: readonly Typed[]): Typed[] {
  const values = new Set(Array.from(el.attributes, (a) => a.value.trim()));
  return typed.filter(({ field, text }) => values.has(text) || field.parentElement === el || field.previousElementSibling?.contains(el) || field.nextElementSibling?.contains(el));
}

export function withoutCopies(text: string, typed: readonly Typed[]): string {
  let out = text;
  for (const [start, end] of copiesIn(text, typed)) out = out.slice(0, start) + out.slice(end);
  return out;
}

// Takes them out of every text and attribute in a copy of some of the page. A copy can be spread over
// several elements, so the text is searched as a whole.
export function removeCopies(root: Element, typed: readonly Typed[]): void {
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
    for (const attr of el.attributes) if (!SITE_NAMES.has(attr.name)) attr.value = withoutCopies(attr.value, typed);
  }
}

// Where a text holds whole copies, the last one first. "art" is not in "Start".
function copiesIn(text: string, typed: readonly Typed[]): Array<[number, number]> {
  const wanted = typed.flatMap((t) => t.letters).filter((w) => w.length <= text.length);
  if (!wanted.length) return [];
  const { letters, at } = squeeze(text);
  const isWord = (s: string): boolean => /^[\p{L}\p{N}]/u.test(s);
  // A letter written as %C3%A9 ends there.
  const cutsWord = (i: number): boolean => i > 0 && isWord(text.slice(i, i + 2)) && isWord(text.slice(i - 1, i)) && !/%[\da-f]{2}$/i.test(text.slice(Math.max(0, i - 3), i));
  const found: Array<[number, number]> = [];
  for (const w of wanted) {
    for (let i = letters.indexOf(w); i >= 0; i = letters.indexOf(w, i + 1)) {
      const [start, end] = [at[i]!, at[i + w.length - 1]! + 1];
      if (!cutsWord(start) && !cutsWord(end)) found.push([start, end]);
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

// Without its spaces and in small letters, and where each letter was.
function squeeze(text: string): { letters: string; at: number[] } {
  const at: number[] = [];
  let letters = "";
  let from = 0;
  const keep = (to: number): void => {
    letters += text.slice(from, to);
    for (let i = from; i < to; i++) at.push(i);
  };
  for (const gap of text.matchAll(GAP)) {
    keep(gap.index);
    from = gap.index + gap[0].length;
  }
  keep(text.length);
  // The small form of a few letters is longer, and then the places would be wrong.
  return { letters: letters.replace(/\p{Lu}/gu, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)), at };
}
