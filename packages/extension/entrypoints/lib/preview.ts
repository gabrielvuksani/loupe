import { seenElement, type Audit, type Finding, type Seen } from "@loupe/engine";
import type { AppliedChange } from "@loupe/engine/in-page";

export type PreviewOutcome = "fixed" | "still failing" | "not checked" | "no effect" | "not found";

// The same words in the panel and in the popover.
export const PREVIEW_SAYS: Record<PreviewOutcome, string> = {
  fixed: "Fixed on the page. It is only a preview, so reloading undoes it.",
  "still failing": "Tried on the page, but it still fails.",
  "not checked": "Changed on the page, but the check did not run, so loupe cannot say if that fixed it.",
  "no effect": "The change did nothing. Something else on the page overrides it.",
  "not found": "That element is no longer on the page. Check it again.",
};

export interface Tried {
  ruleId: string;
  el: Element | null;
}

// Fixed means the failure is gone and a check that ran says so. A note that is left is not a failure.
export function previewOutcome(applied: ReadonlyArray<AppliedChange["result"]>, after: { score: Audit["score"]; findings: readonly Finding[] }, isTried: (selector: string, ruleId: string) => boolean): PreviewOutcome {
  if (applied.every((r) => r === "not found")) return "not found";
  if (applied.every((r) => r === "no effect" || r === "not found")) return "no effect";
  if (after.score === null) return "not checked";
  return after.findings.some((f) => f.category !== "note" && isTried(f.selector, f.ruleId)) ? "still failing" : "fixed";
}

// The same element can get another selector when the page changes, so compare the elements.
export function matches(tried: readonly Tried[], seen: Seen): (selector: string, ruleId: string) => boolean {
  return (selector, ruleId) => {
    const el = seenElement(seen, selector);
    return el !== null && tried.some((t) => t.ruleId === ruleId && t.el === el);
  };
}
