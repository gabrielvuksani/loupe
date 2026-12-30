import { anyShadowRoot, elementsIn, isAnythingTyped, own } from "@loupe/engine";

// Runs in every frame of a page, before a picture of it and after. Says whether anything is typed there. Every
// doubt means yes, because a wrong yes only costs the person a click.
export default defineUnlistedScript((): boolean => {
  try {
    return isAnythingTyped() || holdsWhatNobodyCanAsk();
  } catch {
    return true;
  }
});

// A PDF can have a form in it, and a frame of another extension a name or an address, like a list of passwords.
// Chrome lets loupe look into neither.
function holdsWhatNobodyCanAsk(): boolean {
  if (document.contentType === "application/pdf") return true;
  const addressOf = (el: Element): string => (el as HTMLObjectElement).data ?? (el as HTMLIFrameElement).src ?? "";
  return Array.from(elementsIn(document.documentElement, anyShadowRoot)).some((el) => own(el).matches("iframe, frame, object, embed") && /^[\w-]*extension:/.test(addressOf(el)));
}
