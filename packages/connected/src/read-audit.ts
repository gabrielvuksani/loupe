import type { Audit, ComputedFix, Finding, FindingCategory, Severity } from "@loupe/engine";

const CATEGORIES: readonly FindingCategory[] = ["a11y", "note", "cross-browser", "responsive"];
const SEVERITIES: readonly Severity[] = ["high", "medium", "low"];

// What came back from a page, built again field by field. Anything of the wrong kind stops here,
// before it is shown in the panel or given to an agent.
export function readAudit(raw: unknown): Audit {
  const a = record(raw);
  return {
    findings: list(a["findings"]).map(readFinding),
    score: a["score"] === null ? null : number(a["score"]),
    checked: number(a["checked"]),
    notChecked: list(a["notChecked"]).map(text),
  };
}

function readFinding(raw: unknown): Finding {
  const f = record(raw);
  return {
    ruleId: text(f["ruleId"]),
    title: text(f["title"]),
    category: oneOf(CATEGORIES, f["category"]),
    severity: oneOf(SEVERITIES, f["severity"]),
    selector: text(f["selector"]),
    ...(f["label"] === undefined ? {} : { label: text(f["label"]) }),
    message: text(f["message"]),
    ...(f["fix"] === undefined ? {} : { fix: readFix(f["fix"]) }),
  };
}

function readFix(raw: unknown): ComputedFix {
  const fix = record(raw);
  const changes = list(fix["changes"]).map(record);
  return { changes: changes.map((c) => ({ property: text(c["property"]), from: text(c["from"]), to: text(c["to"]) })), rationale: text(fix["rationale"]) };
}

const wrong = (): never => {
  throw new Error("loupe could not read the result of its own check on this page.");
};
const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : wrong());
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : wrong());
const text = (v: unknown): string => (typeof v === "string" ? v : wrong());
const number = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : wrong());
const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T => allowed.find((a) => a === v) ?? wrong();
