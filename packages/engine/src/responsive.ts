import type { Finding } from "./types";

// One viewport probe: the rendered document width and the elements that spill
// past the right edge. The connected adapter gathers these at each width.
export interface ViewportProbe {
  width: number;
  documentWidth: number;
  overflow: Array<{ selector: string; label: string; overflowBy: number }>;
}

// Horizontal overflow is an objective responsive bug: at this width the page
// scrolls sideways. We flag it per offending width and name the worst culprits.
// No computed fix is attached, because the root cause (a fixed width, an unbroken
// string, an unconstrained image) genuinely varies; the value is precise
// detection and a target, which the agent then resolves.
export function responsiveFindings(probes: readonly ViewportProbe[]): Finding[] {
  const findings: Finding[] = [];
  for (const p of probes) {
    const past = Math.round(p.documentWidth - p.width);
    if (past <= 1) continue; // fits, within a 1px rounding tolerance
    const worst = [...p.overflow].sort((a, b) => b.overflowBy - a.overflowBy).slice(0, 2);
    const culprits = worst.length
      ? ` Worst: ${worst.map((o) => `${o.label} (+${Math.round(o.overflowBy)}px)`).join(", ")}.`
      : " loupe could not find what sticks out.";
    findings.push({
      ruleId: "responsive-overflow",
      title: "Scrolls sideways",
      category: "responsive",
      severity: past > 16 ? "high" : "medium",
      selector: worst[0]?.selector ?? ":root",
      label: worst[0]?.label ?? "Whole page",
      message: `At ${p.width}px wide the page is ${Math.round(p.documentWidth)}px, so it scrolls sideways by ${past}px.${culprits}`,
    });
  }
  return findings;
}
