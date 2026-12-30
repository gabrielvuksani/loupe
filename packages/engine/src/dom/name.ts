import { own } from "./selector";
import { EDGE, hasLettersOf, TYPED, TYPED_FIELD, withoutCopies, withoutCopiesAcross } from "./typed";

// One node of the tree axe keeps of a page. It takes the words of a name from these two.
export interface AxeNode {
  actualNode: Node;
  attr(name: string): string | null;
  props: { nodeValue?: string | null; value?: unknown };
}

const WORDS = new Set(["aria-label", "alt", "title", "placeholder", "summary"]);
// What axe calls a button that has no words.
const OF_AXE = /^\s*(Submit|Reset)?\s*$/;

// The name axe gives an element, without what somebody typed. axe joins words without a space, and in what comes
// out nobody can tell a copy from the letters of a longer word. So the pieces are cleaned on their way in: while
// axe works out this one name, each text and attribute it reads has no copy in it, and an edge on both sides.
// `tree` is any node of its tree.
export function nameWithoutTyped(accessibleText: () => string, tree: AxeNode, typed: readonly string[]): string {
  // The texts axe has read, in that order, as far as they are cleaned.
  const texts = new Map<Node, string>();
  const readText = (node: Node, text: string): string => {
    const { parentElement } = node;
    if (!texts.has(node)) texts.set(node, parentElement && own(parentElement).closest(TYPED) ? "" : text);
    return withEdges(texts.get(node)!);
  };
  const readWords = (words: string): string => withEdges(withoutCopies(words, typed));
  for (;;) {
    const name = whileReading(tree, readText, readWords, accessibleText);
    const read = [...texts];
    const left = withoutCopiesAcross(read.map(([, text]) => text), typed);
    read.forEach(([node], i) => texts.set(node, left[i]!));
    // Without a copy that was in it, axe can take the name from somewhere else.
    if (read.some(([, text], i) => text !== left[i])) continue;
    // Between two edges is what loupe has cleaned. Where the rest comes from it cannot tell.
    const known = name.split(EDGE).map((part, i) => (i % 2 || OF_AXE.test(part) || !hasLettersOf(part, typed) ? part : ""));
    return withoutCopies(known.join(EDGE), typed).replaceAll(EDGE, "");
  }
}

// Inside the spaces around it, because axe goes by those. Without any words there is nothing to mark.
function withEdges(text: string): string {
  const words = text.replaceAll(EDGE, "").trim();
  return words ? text.replaceAll(EDGE, "").replace(words, () => EDGE + words + EDGE) : text;
}

// Changes what axe reads from its own nodes, until `work` is done. The page is not touched.
function whileReading<T>(tree: AxeNode, readText: (node: Node, text: string) => string, readWords: (words: string) => string, work: () => T): T {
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
        const value = readAttr.call(this, name);
        return value !== null && WORDS.has(name) ? readWords(value) : value;
      },
    },
    props: {
      ...props,
      get(this: AxeNode): AxeNode["props"] {
        const all = readProps.call(this);
        const { actualNode } = this;
        return Object.create(all, {
          nodeValue: { get: () => (actualNode instanceof Text ? readText(actualNode, actualNode.data) : all.nodeValue) },
          value: { get: () => (typeof all.value !== "string" ? all.value : own(actualNode as Element).matches(TYPED_FIELD) ? "" : readWords(all.value)) },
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
