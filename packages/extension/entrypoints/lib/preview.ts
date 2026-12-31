import { isFailure, seenElement, type Audit, type Finding, type Seen } from "@loupe/engine";
import type { AppliedChange } from "@loupe/engine/in-page";

export type PreviewOutcome = "fixed" | "still failing" | "not checked" | "no effect" | "not found";

// The same words in the panel and in the popover.
export const PREVIEW_SAYS: Record<PreviewOutcome, string> = {
  fixed: "Fixed on the page. It is only a preview, so reloading undoes it.",
  "still failing": "Tried on the page, but it still fails.",
  "not checked": "Changed on the page, but loupe could not check the result, so it cannot say if that fixed it.",
  "no effect": "The change did nothing. Something else on the page overrides it.",
  "not found": "That element is no longer on the page. Check it again.",
};

export interface Tried {
  ruleId: string;
  el: Element | null;
}
// What the check after a preview says about the fixes that were tried.
export interface Verdict {
  // This failure is one of those that were to be fixed.
  fails: (f: Finding) => boolean;
  // The check looked at every one of those elements again, and it passed.
  passes: boolean;
}

// Fixed means that the rule looked again and the element passed. That the failure is gone is not enough:
// the text can have moved into another element, or be out of sight. A note that is left is not a failure.
export function previewOutcome(applied: ReadonlyArray<AppliedChange["result"]>, after: { score: Audit["score"]; findings: readonly Finding[] }, tried: Verdict): PreviewOutcome {
  if (applied.every((r) => r === "not found")) return "not found";
  const fails = after.findings.some((f) => isFailure(f) && tried.fails(f));
  // Also when no style has changed, because the same fix can be there already from a moment ago.
  if (after.score !== null && tried.passes && !fails) return "fixed";
  if (applied.every((r) => r === "no effect" || r === "not found")) return "no effect";
  return after.score !== null && fails ? "still failing" : "not checked";
}

// The same element can get another selector when the page changes, so compare the elements.
export function verdictOn(tried: readonly Tried[], seen: Seen): Verdict {
  return {
    fails: (f) => {
      const el = seenElement(seen, f.selector);
      return el !== null && tried.some((t) => t.ruleId === f.ruleId && t.el === el);
    },
    passes: tried.every(({ ruleId, el }) => el !== null && seen.passed.some((p) => p.ruleId === ruleId && p.el.deref() === el)),
  };
}
