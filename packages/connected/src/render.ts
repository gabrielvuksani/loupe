import { analyze as analyzeCss } from "@projectwallace/css-analyzer";
import {
  focusFindings,
  mergeDesignSystems,
  profileDelta,
  reducedMotionFindings,
  responsiveFindings,
  tokensFromCss,
  type Audit,
  type ProfileDelta,
} from "@loupe/engine";
import type { AppliedChange, Change } from "@loupe/engine/in-page";
import { withBrowser, type Beside } from "./browser";
import { loadDesignSystem } from "./design-system";
import { probeFocus } from "./focus-probe";
import type { LighthouseScores } from "./lighthouse-adapter";
import { readAudit } from "./read-audit";
import { visualDelta, type VisualDelta } from "./visual-delta";

interface Visit {
  url: string;
  // Why this may not be the page that was asked for: an error answer, or another address.
  notices: string[];
}

const auditPage = async (beside: Beside): Promise<Audit> => readAudit(await beside(() => __loupe.audit()));

// The score comes from the check the panel runs too, so both show the same number. Focus, motion,
// sideways scrolling and browser support need a browser loupe controls. They are listed, not scored.
export interface UrlReport extends Audit, Visit {
  browsers: string[];
  lighthouse: LighthouseScores | null;
}

// Everything loupe can check about one page. With a project folder it also uses that project's
// design tokens and browser list.
export async function renderAndAnalyze(url: string, projectRoot?: string): Promise<UrlReport> {
  return withBrowser(url, async (open, guard) => {
    // Large, and only this check needs them.
    const { crossBrowserFindings, resolveTargets } = await import("./cross-browser");
    const { runLighthouse } = await import("./lighthouse-adapter");
    const { page, beside, notices } = await open();
    const { css, rootPx } = await beside(collectCss);
    const tokens = projectRoot ? loadDesignSystem(projectRoot) : null;
    const system = tokens ? mergeDesignSystems(tokens.system, tokensFromCss(css, rootPx)) : undefined;
    const audit = readAudit(await beside((s) => __loupe.audit(s), system));
    const focus = await probeFocus(page, beside);
    const widths = [];
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      widths.push({ width, ...(await beside(() => __loupe.overflow())) });
    }
    const { browsers, problems } = resolveTargets(projectRoot);
    const notChecked = [...audit.notChecked, ...(tokens?.problems ?? []), ...problems, ...refusals(guard.refused), ...(focus.skipped ? [focus.skipped] : [])];
    const lighthouse = await runLighthouse(url, guard.url).catch((e: unknown) => {
      notChecked.push(`Lighthouse, because it did not run (${e instanceof Error ? e.message : String(e)}).`);
      return null;
    });
    return {
      url,
      notices,
      ...audit,
      notChecked,
      findings: [...audit.findings, ...focusFindings(focus.probes), ...responsiveFindings(widths), ...crossBrowserFindings(usedProperties(css), browsers)],
      browsers,
      lighthouse,
    };
  });
}

export interface ReverifyReport extends Visit {
  before: Audit;
  after: Audit;
  applied: AppliedChange[];
  visualDelta: VisualDelta;
}

// Check a page, try fixes on it, and run the same check again. Without fixes, it tries the ones
// loupe worked out. An empty list just checks the page as it is now.
export async function reverifyAfterFix(url: string, fixes?: Change[]): Promise<ReverifyReport> {
  return withBrowser(url, async (open) => {
    const { page, beside, notices } = await open();
    const before = await auditPage(beside);
    const beforePicture = await page.screenshot({ animations: "disabled" });
    const failures = before.findings.filter((f) => f.category === "a11y");
    const changes = fixes ?? failures.flatMap((f) => (f.fix?.changes ?? []).map((c) => ({ selector: f.selector, property: c.property, to: c.to })));
    const applied = await beside((c) => __loupe.apply(c), changes);
    const after = await auditPage(beside);
    const afterPicture = await page.screenshot({ animations: "disabled" });
    return { url, notices, before, after, applied, visualDelta: visualDelta(beforePicture, afterPicture) };
  });
}

// One way of looking at a page: a window size plus the visitor's color and motion settings.
export interface RenderProfile {
  name: string;
  viewport: { width: number; height: number };
  colorScheme?: "light" | "dark" | "no-preference";
  reducedMotion?: "reduce" | "no-preference";
}

export interface ProfileReport extends Audit {
  profile: string;
  screenshot?: string; // PNG data URL, only when asked for
}

export interface MultiProfileReport extends Visit {
  profiles: ProfileReport[];
  delta: ProfileDelta;
}

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
export const DEFAULT_PROFILES: readonly RenderProfile[] = [
  { name: "desktop light", viewport: desktop },
  { name: "desktop dark", viewport: desktop, colorScheme: "dark" },
  { name: "tablet light", viewport: { width: 768, height: 1024 } },
  { name: "phone light", viewport: phone },
  { name: "phone dark", viewport: phone, colorScheme: "dark" },
  { name: "desktop reduced motion", viewport: desktop, reducedMotion: "reduce" },
];

export async function renderProfiles(
  url: string,
  profiles: readonly RenderProfile[] = DEFAULT_PROFILES,
  { screenshots = false }: { screenshots?: boolean } = {},
): Promise<MultiProfileReport> {
  checkNames(profiles);
  return withBrowser(url, async (open, guard) => {
    const reports: ProfileReport[] = [];
    const notices = new Set<string>();
    for (const { name, viewport, colorScheme = "light", reducedMotion = "no-preference" } of profiles) {
      const { page, beside, notices: here } = await open({ viewport, colorScheme, reducedMotion });
      for (const notice of here) notices.add(notice);
      const audit = await auditPage(beside);
      const findings = [...audit.findings, ...responsiveFindings([{ width: viewport.width, ...(await beside(() => __loupe.overflow())) }])];
      // Only when less motion was asked for. Otherwise an animation is not a fault.
      if (reducedMotion === "reduce") findings.push(...reducedMotionFindings(await beside(() => __loupe.runningAnimations())));
      const picture = screenshots ? { screenshot: `data:image/png;base64,${(await page.screenshot()).toString("base64")}` } : {};
      reports.push({ profile: name, ...audit, notChecked: [...audit.notChecked, ...refusals(guard.refused)], findings, ...picture });
      await page.context().close();
    }
    return { url, notices: [...notices], profiles: reports, delta: profileDelta(reports) };
  });
}

// Everything found is kept by the name of its profile.
function checkNames(profiles: readonly RenderProfile[]): void {
  const names = profiles.map((p) => String(p.name ?? "").trim());
  if (names.includes("")) throw new Error("Every profile needs a name.");
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`Two profiles are called "${twice}". Give each one a name of its own.`);
}

function refusals(refused: readonly string[]): string[] {
  const hosts = [...new Set(refused)];
  return hosts.length ? [`Parts of the page from ${hosts.join(", ")}, which loupe will not open.`] : [];
}

function usedProperties(css: string): string[] {
  try {
    return Object.keys(analyzeCss(css).properties.unique);
  } catch {
    return [];
  }
}

// The text of every stylesheet the page can read, and what 1rem is there. Sheets from other sites
// are closed to it.
function collectCss(): { css: string; rootPx: number } {
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css += `${rule.cssText}\n`;
    } catch {
      continue;
    }
  }
  return { css, rootPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) };
}
