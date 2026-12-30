import type { Audit, ElementSnapshot, SourceLocation } from "../types";
import { ancestorsOf } from "./capture";
import { own } from "./selector";
import { cleanAttribute, copyWithoutFields, removeCopies, textOf, withoutCodes, withoutCopies, type Typed } from "./typed";

// The one way out of the page. Everything an answer says in the page's own words is named in this file, and
// leaves without what somebody typed. The rest is loupe's own and stays as it is: styles, sizes, ratios, and
// the changes of a fix. A selector is a key that other things go by, so `describe` makes it without from the start.

// What was found, once axe is done.
export function handOver<T extends Audit & Pick<ElementSnapshot, "a11y">>(answer: T, typed: readonly string[]): T {
  const { a11y, findings } = answer;
  return {
    ...answer,
    findings: findings.map((f) => (f.ruleId.startsWith("axe:") ? { ...f, message: withoutCodes(f.message, typed) } : f)),
    ...(a11y ? { a11y: { role: cleanAttribute("role", a11y.role, typed), name: tidy(withoutCopies(a11y.name, typed), 120) } } : {}),
  };
}

const IDENTIFYING_ATTRS = ["id", "data-testid", "data-test", "data-cy", "name", "type", "href", "aria-label", "placeholder", "role", "title", "for"];
const BUTTON_INPUTS = "input:is([type=submit], [type=button], [type=reset])";

// The words, the HTML and the names of one element, for an agent to find it in the source. Read together with
// what was typed, before anything else can happen on the page.
export function wordsOf(el: Element, typed: Typed): Pick<ElementSnapshot, "text" | "outerHTML" | "attrs" | "source" | "ancestors"> {
  const copy = copyWithoutFields(el, typed);
  removeCopies(copy, typed.words);
  const text = tidy(textOf(copy, 120), 120);
  const names = own(copy).matches(BUTTON_INPUTS) ? [...IDENTIFYING_ATTRS, "value"] : IDENTIFYING_ATTRS;
  const attrs = names.map((name) => [name, (own(copy).getAttribute(name) ?? "").slice(0, 80)] as const).filter(([, value]) => value.trim());
  const source = sourceOf(el, copy);
  const ancestors = ancestorsOf(el).map(({ id, role, ...a }) => ({ ...a, ...named("id", id, typed.words), ...named("role", role, typed.words) }));
  return {
    outerHTML: own(copy).outerHTML.slice(0, 600),
    ...(text ? { text } : {}),
    ...(attrs.length ? { attrs: Object.fromEntries(attrs) } : {}),
    ...(source ? { source } : {}),
    ...(ancestors.length ? { ancestors } : {}),
  };
}

const tidy = (text: string, most: number): string => text.replace(/\s+/g, " ").trim().slice(0, most);

function named(name: "id" | "role", value: string | undefined, typed: readonly string[]): { id?: string; role?: string } {
  const left = value && cleanAttribute(name, value, typed);
  return left ? { [name]: left } : {};
}

// Written into the page by dev tools: data-source="src/Hero.tsx:42", or a Vite inspector plugin. Part of a
// path leads to another file, so one that lost something is left out.
function sourceOf(el: Element, copy: Element): SourceLocation | undefined {
  const raw = own(copy).getAttribute("data-source") ?? own(copy).getAttribute("data-inspector-relative-path");
  if (raw !== (own(el).getAttribute("data-source") ?? own(el).getAttribute("data-inspector-relative-path"))) return undefined;
  const m = raw?.match(/^([^\s:]+\.\w+)(?::(\d+))?(?::\d+)?$/);
  if (!m) return undefined;
  const line = Number(m[2] ?? own(el).getAttribute("data-inspector-line"));
  return line > 0 ? { file: m[1]!, line } : { file: m[1]! };
}
