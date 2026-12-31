import type { Finding } from "./types";

// One control, compared as pictures: does anything near it change when it has keyboard focus?
export interface FocusProbe {
  selector: string;
  label: string;
  changed: boolean;
}

// focus-visible (WCAG 2.4.7): keyboard users must be able to see where they are.
export function focusFindings(probes: readonly FocusProbe[]): Finding[] {
  return probes
    .filter((p) => !p.changed)
    .map((p) => ({
      ruleId: "focus-visible",
      title: "No visible keyboard focus",
      category: "a11y",
      severity: "medium",
      selector: p.selector,
      label: p.label,
      message: "Nothing changes on screen when this control has keyboard focus. Add an outline or a ring on :focus-visible.",
    }));
}
