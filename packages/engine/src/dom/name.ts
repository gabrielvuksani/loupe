import { own } from "./selector";
import { EDGE, isField, withoutCopies, withoutCopiesAcross, type Typed } from "./typed";

// One node of the tree axe keeps of a page. It takes the words of a name from these two.
export interface AxeNode {
  actualNode: Node;
  attr(name: string): string | null;
  // What a web component says about itself without an attribute.
  elementInternals?: Partial<ARIAMixin> | null;
  props: { nodeValue?: string | null; value?: unknown };
}

const WORDS = new Set(["aria-label", "alt", "title", "placeholder", "summary"]);
// axe also takes these from the element or its internals, when there is no attribute.
const WITHOUT_ATTRIBUTE: Partial<Record<string, "ariaLabel" | "ariaValueNow">> = { "aria-label": "ariaLabel", "aria-valuenow": "ariaValueNow" };
// What axe calls buttons that have no words.
const OF_AXE = /^(\s|Submit|Reset)*$/;

// The name axe gives an element, without what somebody typed. axe joins words without a space, and in what comes
// out nobody can tell a copy from the letters of a longer word. So the pieces are cleaned on their way in: while
// axe works out this one name, each text and attribute it reads has no copy in it, and an edge on both sides. In the
// name only those pieces count. axe also reads the page past its own nodes, and nobody has cleaned that. When nobody
// typed anything there is nothing to clean, and the name is axe's own.
// `tree` is any node of its tree.
export function nameWithoutTyped(accessibleText: (el: Element) => string, el: Element, tree: AxeNode, typed: Typed): string {
  if (!typed.isAny) return accessibleText(el);
  // The texts axe has read, in that order, as far as they are cleaned.
  const texts = new Map<Text, string>();
  const given = new Set<string>();
  const numbers: string[] = [];
  // Something in an editor has a name of its own, and gives none to what is around it.
  const isOfEditor = (node: Node): boolean => node !== el && typed.inside.has(node);
  // The edges go inside the spaces around it, because axe goes by those. Without any words there is nothing to mark.
  const give = (text: string): string => {
    const clean = text.replaceAll(EDGE, "");
    const words = clean.trim();
    if (!words) return clean;
    given.add(inOneLine(words));
    return clean.replace(words, () => EDGE + words + EDGE);
  };
  const read: Readers = {
    text(node) {
      if (!texts.has(node)) texts.set(node, typed.inside.has(node) ? "" : node.data);
      return give(texts.get(node)!);
    },
    words: (node, words) => give(isOfEditor(node) ? "" : withoutCopies(words, typed.words)),
    // axe makes a number of it, and that has no room for an edge. So it gets another one to write, and that one is
    // changed back in the name.
    number: (node, value) => standIn(numbers.push(isOfEditor(node) ? "" : String(Number(value) || 0)) - 1),
  };
  for (;;) {
    given.clear();
    numbers.length = 0;
    const written = whileReading(tree, read, () => accessibleText(el));
    const name = numbers.reduce((text, number, i) => text.replaceAll(standIn(i), () => give(number)), written);
    const before = [...texts];
    const left = withoutCopiesAcross(before.map(([, text]) => text), typed.words);
    before.forEach(([node], i) => texts.set(node, left[i]!));
    // Without a copy that was in it, axe can take the name from somewhere else.
    if (before.some(([, text], i) => text !== left[i])) continue;
    const known = name.split(EDGE).map((part) => (OF_AXE.test(part) || given.has(inOneLine(part)) ? part : ""));
    return withoutCopies(known.join(EDGE), typed.words).replaceAll(EDGE, "");
  }
}

// A number for each one axe asks for. No other one looks like it or is a part of it, and axe writes it just like this.
const standIn = (i: number): string => `1.${String(i).padStart(6, "0")}1e+300`;
// The way axe writes a name.
const inOneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// What axe gets for each thing it reads.
interface Readers {
  text(node: Text): string;
  words(node: Node, words: string): string;
  number(node: Node, value: string): string;
}

// Changes what axe reads from its own nodes, until `work` is done. The page is not touched.
function whileReading<T>(tree: AxeNode, read: Readers, work: () => T): T {
  const kind = Object.getPrototypeOf(tree) as AxeNode;
  const attr = Object.getOwnPropertyDescriptor(kind, "attr") as TypedPropertyDescriptor<AxeNode["attr"]> | undefined;
  const props = Object.getOwnPropertyDescriptor(kind, "props") as TypedPropertyDescriptor<AxeNode["props"]> | undefined;
  const [readAttr, readProps] = [attr?.value, props?.get];
  // Another version of axe could read its words some other way. Then there is no answer, and never one that was
  // not cleaned.
  if (!attr || !props || !readAttr || !readProps) throw new Error("loupe does not know how this axe reads a page");
  Object.defineProperties(kind, {
    attr: {
      ...attr,
      value(this: AxeNode, name: string): string | null {
        const other = WITHOUT_ATTRIBUTE[name];
        const value = readAttr.call(this, name) ?? (other ? (own(this.actualNode as Element)[other] ?? this.elementInternals?.[other] ?? null) : null);
        if (value === null) return null;
        return name === "aria-valuenow" ? read.number(this.actualNode, value) : WORDS.has(name) ? read.words(this.actualNode, value) : value;
      },
    },
    props: {
      ...props,
      get(this: AxeNode): AxeNode["props"] {
        const all = readProps.call(this);
        const { actualNode } = this;
        return Object.create(all, {
          nodeValue: { get: () => (actualNode instanceof Text ? read.text(actualNode) : all.nodeValue) },
          value: { get: () => (typeof all.value !== "string" ? all.value : isField(actualNode as Element) ? "" : read.words(actualNode, all.value)) },
        }) as AxeNode["props"];
      },
    },
  });
  try {
    return work();
  } finally {
    Object.defineProperties(kind, { attr, props });
  }
}
