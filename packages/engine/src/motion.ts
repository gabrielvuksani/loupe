import type { Finding } from "./types";

// An animation that is still running, and has no end, on a page that was asked for less motion.
export interface AnimationProbe {
  selector: string;
  label: string;
  name: string;
}

export function reducedMotionFindings(probes: readonly AnimationProbe[]): Finding[] {
  return probes.map((p) => ({
    ruleId: "reduced-motion",
    title: "Ignores reduced motion",
    category: "a11y",
    severity: "medium",
    selector: p.selector,
    label: p.label,
    message: `The "${p.name}" animation never stops, even for people who asked for less motion. Put it inside @media (prefers-reduced-motion: no-preference), unless it shows that something is loading.`,
  }));
}
