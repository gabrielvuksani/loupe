import { childrenOf, idOf, own } from "./selector";
import { holdsCode } from "./typed";

type Root = Document | ShadowRoot;

// A selector string can cross open shadow roots with this separator.
const INTO_SHADOW = " >>> ";

export interface Place {
  selector: string;
  label: string;
}

// `selector` matches exactly this element. `label` is the short form for people. Everything finds the element
// by its selector later, so nothing can be taken out of it then. An id that holds a code somebody typed is
// left out from the start, and the element goes by its place instead.
export function describe(el: Element, typed: readonly string[]): Place {
  const nameOf = (node: Element): string => (holdsCode(idOf(node), typed) ? "" : idOf(node));
  return { selector: exactSelector(el, nameOf), label: shortLabel(el, nameOf(el)) };
}

function exactSelector(el: Element, nameOf: (node: Element) => string): string {
  const root = own(el).getRootNode() as Root;
  const path: string[] = [];
  for (let node: Element | null = el; node; node = own(node).parentElement) {
    const id = nameOf(node);
    const byId = id ? `#${CSS.escape(id)}` : "";
    path.unshift(byId && matchesOnly(root, byId, node) ? byId : step(node));
    if (matchesOnly(root, path.join(" > "), el)) break;
    // Pin the top of a shadow root, in case the same path also exists deeper down.
    if (!own(node).parentElement && root instanceof ShadowRoot) path.unshift(":host");
  }
  const here = path.join(" > ");
  return root instanceof ShadowRoot ? exactSelector(root.host, nameOf) + INTO_SHADOW + here : here;
}

function step(el: Element): string {
  const { localName, parentNode } = own(el);
  const tag = CSS.escape(localName);
  const siblings = (parentNode ? childrenOf(parentNode) : []).filter((c) => own(c).localName === localName);
  return siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(el) + 1})` : tag;
}

function matchesOnly(root: Root, selector: string, el: Element): boolean {
  const found = root.querySelectorAll(selector);
  return found.length === 1 && found[0] === el;
}

function shortLabel(el: Element, id: string): string {
  if (el === document.documentElement) return "Whole page";
  const { localName, classList } = own(el);
  if (id) return `${localName}#${id}`;
  return classList[0] ? `${localName}.${classList[0]}` : step(el);
}

// The one element a selector matches, or null when there is none or more than one.
export function find(selector: string): Element | null {
  const found = findAll(selector);
  return found.length === 1 ? found[0]! : null;
}

export function findAll(selector: string): Element[] {
  let roots: Array<Root | null> = [document];
  let found: Element[] = [];
  for (const part of selector.split(INTO_SHADOW)) {
    try {
      found = roots.flatMap((root) => (root ? Array.from(root.querySelectorAll(part)) : []));
    } catch {
      return []; // not a selector this browser understands
    }
    roots = found.map((el) => own(el).shadowRoot);
  }
  return found;
}
