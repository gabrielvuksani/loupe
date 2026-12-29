import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import bcd from "@mdn/browser-compat-data" with { type: "json" };
import browserslist from "browserslist";
import type { Finding } from "@loupe/engine";

interface Support {
  version_added?: string | boolean | null;
  version_removed?: string | boolean | null;
  flags?: unknown;
}
type Compat = { __compat?: { support?: Record<string, Support | Support[]> } };
// The published types are deep and recursive. This is the narrow slice loupe reads.
const cssProperties = (bcd as unknown as { css: { properties: Record<string, Compat> } }).css.properties;

// browserslist names and the names in the support data. Browsers with no clear match are left out.
const NAME_TO_BCD: Record<string, string> = {
  chrome: "chrome",
  edge: "edge",
  firefox: "firefox",
  safari: "safari",
  opera: "opera",
  ie: "ie",
  ios_saf: "safari_ios",
  and_chr: "chrome_android",
  and_ff: "firefox_android",
  op_mob: "opera_android",
  samsung: "samsunginternet_android",
  android: "webview_android",
};

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.replace(/\.$/, "");

// The browsers to support, like "chrome 99": the project's own list, or the common defaults, and why
// its own could not be used. Never the list of whatever folder the daemon was started in.
export function resolveTargets(projectRoot?: string): { browsers: string[]; problems: string[] } {
  const usual = browserslist("defaults");
  if (!projectRoot) return { browsers: usual, problems: [] };
  const unread = (reason: string, used: string): string => `Your own browser list, because it could not be read (${reason}). ${used}`;
  const USUAL = "The usual browsers were used.";
  // It remembers what it read, and loupe goes on running while somebody edits the list.
  browserslist.clearCaches();
  try {
    const browsers = browserslist(undefined, { path: projectRoot });
    const used = browserslist.findConfigFile(projectRoot);
    const reason = passedOver(projectRoot, used);
    return { browsers, problems: reason ? [unread(reason, used ? `The one in ${used} was used.` : USUAL)] : [] };
  } catch (e) {
    return { browsers: usual, problems: [unread(why(e), USUAL)] };
  }
}

// browserslist only prints a warning about a package.json it cannot read, and looks further up. This
// says why, when that file has a list and was nearer than the one that was used.
function passedOver(from: string, used: string | undefined): string | null {
  for (let dir = resolve(from); !used || dirname(used) !== dir; dir = dirname(dir)) {
    try {
      const text = readFileSync(join(dir, "package.json"), "utf8").replace(/^\uFEFF/, "");
      if (text.includes('"browserslist"')) JSON.parse(text);
    } catch (e) {
      if (!/^(ENOENT|ENOTDIR|EISDIR)$/.test((e as NodeJS.ErrnoException).code ?? "")) return `package.json: ${why(e)}`;
    }
    if (dir === dirname(dir)) break;
  }
  return null;
}

// "14.5-14.8" is a range. Its oldest version is the one that has to work.
function versionParts(version: string): number[] | null {
  const oldest = version.replace("\u2264", "").split("-")[0]!;
  return /^\d+(\.\d+)*$/.test(oldest) ? oldest.split(".").map(Number) : null;
}

function isBefore(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

// True only when the data clearly says this version does not have the property. Anything unclear
// counts as supported. That includes support behind a vendor prefix: the browser that read the
// CSS has already dropped or renamed those, so loupe cannot tell whether the page has them.
function lacks(property: string, browser: string, version: number[]): boolean {
  const support = cssProperties[property]?.__compat?.support?.[browser];
  if (!support) return false;
  return [support].flat().every((s) => {
    if (s.flags || s.version_added === false || s.version_added === "preview") return true;
    const added = typeof s.version_added === "string" ? versionParts(s.version_added) : null;
    const removed = typeof s.version_removed === "string" ? versionParts(s.version_removed) : null;
    return (added !== null && isBefore(version, added)) || (removed !== null && !isBefore(version, removed));
  });
}

// At most one finding per property, naming every target browser that lacks it.
export function crossBrowserFindings(usedProperties: readonly string[], targets: readonly string[]): Finding[] {
  return usedProperties.flatMap((property): Finding[] => {
    const missing = targets.filter((target) => {
      const [name = "", version = ""] = target.split(" ");
      const browser = NAME_TO_BCD[name];
      const parts = versionParts(version);
      return browser !== undefined && parts !== null && lacks(property, browser, parts);
    });
    if (missing.length === 0) return [];
    return [
      {
        ruleId: "cross-browser",
        title: "Missing in a browser you support",
        category: "cross-browser",
        severity: missing.length > 1 ? "medium" : "low",
        selector: `css-property:${property}`,
        label: property,
        message: `The CSS property ${property} does not work in ${missing.join(", ")}.`,
      },
    ];
  });
}
