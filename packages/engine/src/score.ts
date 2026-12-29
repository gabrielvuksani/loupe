import type { Finding, Severity } from "./types";

const COST: Record<Severity, number> = { high: 0.12, medium: 0.07, low: 0.03 };

// The accessibility score, 0 to 100. Each kind of failure takes a share of what is left,
// by how serious it is. More places cost more, but slowly: ten places cost twice what one
// does. So a large site does not sink to 0, and every fix still helps.
export function scoreFindings(findings: readonly Finding[]): number {
  const kinds = new Map<string, { cost: number; places: Set<string> }>();
  for (const f of findings) {
    if (f.category !== "a11y") continue;
    const kind = kinds.get(f.ruleId) ?? { cost: 0, places: new Set() };
    kind.cost = Math.max(kind.cost, COST[f.severity]);
    kind.places.add(f.selector);
    kinds.set(f.ruleId, kind);
  }
  let left = 100;
  for (const { cost, places } of kinds.values()) left *= (1 - cost) ** (1 + Math.log10(places.size));
  return Math.round(left);
}
