import { own, parentOf } from "./selector";

// What an element is laid out in. One that is placed by hand skips what is in between, and a fixed one
// goes by the window, unless something around it is moved or painted by itself. An open dialog or menu is
// drawn apart from everything around it.
export function boxAround(el: Element): Element | "window" | null {
  const { position } = getComputedStyle(el);
  if (position !== "absolute" && position !== "fixed") return parentOf(el);
  for (let n = own(el).matches(":modal, :popover-open") ? null : parentOf(el); n && n !== document.documentElement; n = parentOf(n)) {
    const around = getComputedStyle(n);
    if (around.display !== "contents" && (holdsFixed(n) || (position === "absolute" && around.position !== "static"))) return n;
  }
  return position === "fixed" ? "window" : null;
}

// These do nothing for a piece of a line of text.
export const isBox = ({ display }: CSSStyleDeclaration): boolean => display !== "inline" && display !== "contents";

// What sticks out of such a box can be seen, and the page does not scroll to it.
export const keepsLayoutIn = ({ contain, contentVisibility }: CSSStyleDeclaration): boolean => /layout|content|strict/.test(contain) || contentVisibility !== "visible";

function holdsFixed(el: Element): boolean {
  const style = getComputedStyle(el);
  const moves = [style.transform, style.translate, style.rotate, style.scale, style.perspective].some((value) => value !== "none");
  const contains = style.contain.includes("paint") || keepsLayoutIn(style);
  const will = /transform|translate|rotate|scale|perspective|filter/.test(style.willChange);
  return (isBox(style) && (moves || contains)) || will || style.filter !== "none" || style.backdropFilter !== "none";
}
