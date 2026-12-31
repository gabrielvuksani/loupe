import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseColor, type DesignSystem } from "@loupe/engine";

const FILE = "loupe.tokens.json";
const LISTS = {
  fontSizes: { kind: "number", example: "[12, 14, 16]" },
  spacing: { kind: "number", example: "[4, 8, 16]" },
  colors: { kind: "string", example: '["#111827", "#2563eb"]' },
  fontFamilies: { kind: "string", example: '["Inter"]' },
} as const;

// The project's own tokens, and in plain words whatever in the file could not be used.
// No file is not a problem.
export function loadDesignSystem(root: string): { system: DesignSystem; problems: string[] } {
  let text: string;
  try {
    text = readFileSync(join(root, FILE), "utf8");
  } catch (e) {
    return { system: {}, problems: (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : [`Your design tokens, because ${FILE} could not be read (${(e as Error).message}).`] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { system: {}, problems: [`Your design tokens, because ${FILE} is not valid JSON (${(e as Error).message}).`] };
  }
  const file = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const system: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [name, { kind, example }] of Object.entries(LISTS)) {
    if (file[name] === undefined) continue;
    const given = Array.isArray(file[name]) ? file[name] : [file[name]];
    const usable = Array.isArray(file[name]) ? given.filter((v) => typeof v === kind && v !== "") : [];
    if (usable.length) system[name] = usable;
    if (usable.length < given.length) problems.push(`Some of "${name}" in ${FILE}. It takes a list of ${kind === "number" ? "numbers, in px" : "text"}, like ${example}.`);
  }
  const colors = (system["colors"] ?? []) as string[];
  const unreadable = colors.filter((c) => !parseColor(c));
  if (unreadable.length) {
    system["colors"] = colors.filter((c) => parseColor(c));
    if (unreadable.length === colors.length) delete system["colors"];
    const named = unreadable.slice(0, 5).map((c) => `"${c.slice(0, 40)}"`).join(", ") + (unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : "");
    const [one, them] = unreadable.length === 1 ? ["color", "it"] : ["colors", "them"];
    problems.push(`The ${one} ${named} in ${FILE}, because loupe cannot read ${them}. Write a color like "#2563eb" or "oklch(60% 0.18 260)".`);
  }
  const unknown = Object.keys(file).filter((name) => !Object.hasOwn(LISTS, name) && !name.startsWith("$"));
  if (unknown.length) problems.push(`"${unknown.join('", "')}" in ${FILE}. loupe reads ${Object.keys(LISTS).join(", ")}.`);
  if (!Object.keys(system).length && !problems.length) problems.push(`Your design tokens, because ${FILE} has none that loupe can use. It reads ${Object.keys(LISTS).join(", ")}.`);
  return { system: system as DesignSystem, problems };
}
