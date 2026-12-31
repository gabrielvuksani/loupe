import type { Finding, Severity } from "@loupe/engine";
import type { MultiProfileReport, ReverifyReport, UrlReport } from "./render";

// Claude Code saves an answer over 50,000 characters to a file instead of reading it.
export const MAX_ANSWER_CHARS = 45_000;
const MAX_TEXT_CHARS = 1000;
const PLACES = [20, 10, 5, 2, 1];

// One problem with one fix, and the places it was found.
interface Group {
  rule: string;
  severity: Severity | "note";
  title: string;
  message: string;
  fix?: string;
  // The sizes and themes it was found in, when it is not in all of them.
  in?: string[];
  places: string[];
  morePlaces?: number;
}

const ORDER: ReadonlyArray<Group["severity"]> = ["high", "medium", "low", "note"];

// The same problem with the same advice is said once, most serious first.
function grouped(findings: ReadonlyArray<Finding & { in?: string[] }>): Group[] {
  const groups = new Map<string, Group>();
  for (const f of findings) {
    const severity = f.category === "note" ? "note" : f.severity;
    const fix = f.fix?.changes.map((c) => `${c.property}: ${c.to}`).join("; ");
    const key = JSON.stringify([f.ruleId, severity, f.message, fix, f.in]);
    const group = groups.get(key);
    if (group) group.places.push(f.selector);
    else groups.set(key, { rule: f.ruleId, severity, title: f.title, message: f.message, ...(fix ? { fix } : {}), ...(f.in ? { in: f.in } : {}), places: [f.selector] });
  }
  return bySeverity([...groups.values()]);
}
const bySeverity = (groups: Group[]): Group[] => groups.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));

type Lists = Record<string, Group[]>;

// The answer as text. When it would be too long it shows fewer places for each problem, then fewer
// problems, the least serious of all lists first. It always says how many are missing.
function write(about: object, lists: Lists): string {
  const all = bySeverity(Object.values(lists).flat());
  const text = (places: number, problems: number): string => {
    const room = new Set(all.slice(0, problems));
    const left = all.slice(problems).reduce((n, g) => n + g.places.length, 0);
    const shown = Object.fromEntries(
      Object.entries(lists).map(([name, groups]) => {
        const kept = groups.filter((g) => room.has(g));
        return [name, kept.map((g) => (g.places.length > places ? { ...g, places: g.places.slice(0, places), morePlaces: g.places.length - places } : g))];
      }),
    );
    return JSON.stringify({ ...about, ...shown, ...(left ? { leftOut: `${left} more findings. Fix these and check again.` } : {}) }, (_key, v: unknown) =>
      typeof v === "string" && v.length > MAX_TEXT_CHARS ? `${v.slice(0, MAX_TEXT_CHARS)}...` : v,
    );
  };
  const total = all.length;
  for (const places of PLACES) {
    const answer = text(places, total);
    if (answer.length <= MAX_ANSWER_CHARS) return answer;
  }
  let problems = total;
  while (problems > 0 && text(1, problems).length > MAX_ANSWER_CHARS) problems = Math.floor(problems * 0.8);
  return text(1, problems);
}

export function urlAnswer({ findings, ...about }: UrlReport): string {
  return write(about, { problems: grouped(findings) });
}

export function profilesAnswer({ url, notices, profiles, delta }: MultiProfileReport): string {
  return write(
    {
      url,
      notices,
      scores: Object.fromEntries(profiles.map((p) => [p.profile, p.score])),
      notChecked: [...new Set(profiles.flatMap((p) => p.notChecked))],
    },
    { everywhere: grouped(delta.common), dependsOnSizeOrTheme: grouped(delta.divergent.map(({ notIn: _elsewhere, ...f }) => f)) },
  );
}

export function reverifyAnswer({ url, notices, before, after, applied, visualDelta }: ReverifyReport): string {
  const count: Record<string, number> = {};
  for (const { result } of applied) count[result] = (count[result] ?? 0) + 1;
  const failed = applied.filter((a) => a.result !== "applied");
  return write(
    {
      url,
      notices,
      score: { before: before.score, after: after.score },
      fixes: count,
      // Said one by one when there are few, and otherwise only what did not work.
      ...(applied.length <= PLACES[0]! ? { applied } : { notApplied: failed.slice(0, PLACES[0]) }),
      changedPixels: visualDelta.changedPixels,
      checked: after.checked,
      notChecked: after.notChecked,
    },
    { stillThere: grouped(after.findings) },
  );
}
