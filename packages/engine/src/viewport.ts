import type { Finding } from "./types";

// Findings gathered from one render profile: a viewport size and CSS media state
// (color scheme, reduced motion) the connected daemon emulates. The engine stays
// DOM-free: the daemon renders each profile and hands the findings here to diff.
export interface ProfileFindings {
  profile: string; // e.g. "desktop-light", "desktop-dark", "phone-dark"
  findings: readonly Finding[];
}

// A finding that does not hold across every profile: the value of rendering more
// than once. The headline case is a contrast failure that only appears in dark
// mode, which a single light-mode render would miss entirely.
export interface DivergentFinding extends Finding {
  in: string[]; // profiles where it is present, in the order they were given
  notIn: string[]; // profiles where it is absent
}

export interface ProfileDelta {
  divergent: DivergentFinding[];
  common: Finding[]; // present in every profile
}

// The same advice about the same element. A failure on a phone and a note on a desktop differ, and
// so do two measurements or two fixes: a color that works in light mode can fail in dark mode.
const keyOf = (f: Finding): string => JSON.stringify([f.category, f.ruleId, f.selector, f.message, f.fix?.changes]);

// Diff findings across render profiles. A finding present in every profile is
// common; one present in some but not all is divergent (it depends on the viewport
// or media state).
export function profileDelta(profiles: readonly ProfileFindings[]): ProfileDelta {
  const order = profiles.map((p) => p.profile);
  const total = profiles.length;

  const seen = new Map<string, { finding: Finding; present: Set<string> }>();
  for (const p of profiles) {
    for (const f of p.findings) {
      const entry = seen.get(keyOf(f));
      if (entry) entry.present.add(p.profile);
      else seen.set(keyOf(f), { finding: f, present: new Set([p.profile]) });
    }
  }

  const divergent: DivergentFinding[] = [];
  const common: Finding[] = [];
  for (const { finding, present } of seen.values()) {
    if (present.size === total) {
      common.push(finding);
      continue;
    }
    divergent.push({
      ...finding,
      in: order.filter((name) => present.has(name)),
      notIn: order.filter((name) => !present.has(name)),
    });
  }
  return { divergent, common };
}
