import { analyze as analyzeCss } from "@projectwallace/css-analyzer";
import {
  focusFindings,
  mergeDesignSystems,
  profileDelta,
  reducedMotionFindings,
  responsiveFindings,
  tokensFromCss,
  type Audit,
  type DesignSystem,
  type ProfileDelta,
} from "@loupe/engine";
import type { AppliedChange, Change } from "@loupe/engine/in-page";
import { withBrowser } from "./browser";
import { loadDesignSystem } from "./design-system";
import { probeFocus } from "./focus-probe";
import type { LighthouseScores } from "./lighthouse-adapter";
import { visualDelta, type VisualDelta } from "./visual-delta";

// The score comes from the check the panel runs too, so both show the same number. Focus, motion,
// sideways scrolling and browser support need a browser loupe controls. They are listed, not scored.
export interface UrlReport extends Audit {
  url: string;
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
    const page = await open();
    const css = await page.evaluate(collectCss);
    const audit = await page.evaluate((s) => __loupe.audit(s), projectRoot ? projectSystem(projectRoot, css) : undefined);
    const focus = await probeFocus(page);
    const widths = [];
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      widths.push({ width, ...(await page.evaluate(() => __loupe.overflow())) });
    }
    const browsers = resolveTargets(projectRoot);
    const notChecked = [...audit.notChecked, ...refusals(guard.refused)];
    if (focus.limited) notChecked.push(`Keyboard focus after the first ${focus.probes.length} controls.`);
    const lighthouse = await runLighthouse(url, guard.url).catch((e: unknown) => {
      notChecked.push(`Lighthouse, because it did not run (${e instanceof Error ? e.message : String(e)}).`);
      return null;
    });
    return {
      url,
      ...audit,
      notChecked,
      findings: [...audit.findings, ...focusFindings(focus.probes), ...responsiveFindings(widths), ...crossBrowserFindings(usedProperties(css), browsers)],
      browsers,
      lighthouse,
    };
  });
}

export interface ReverifyReport {
  url: string;
  before: Audit;
  after: Audit;
  applied: AppliedChange[];
  visualDelta: VisualDelta;
}

// Check a page, try fixes on it, and run the same check again. Without fixes, it tries the ones
// loupe worked out. An empty list just checks the page as it is now.
export async function reverifyAfterFix(url: string, fixes?: Change[]): Promise<ReverifyReport> {
  return withBrowser(url, async (open) => {
    const page = await open();
    const before = await page.evaluate(() => __loupe.audit());
    const beforePicture = await page.screenshot({ animations: "disabled" });
    const failures = before.findings.filter((f) => f.category === "a11y");
    const changes = fixes ?? failures.flatMap((f) => (f.fix?.changes ?? []).map((c) => ({ selector: f.selector, property: c.property, to: c.to })));
    const applied = await page.evaluate((c) => __loupe.apply(c), changes);
    const after = await page.evaluate(() => __loupe.audit());
    const afterPicture = await page.screenshot({ animations: "disabled" });
    return { url, before, after, applied, visualDelta: visualDelta(beforePicture, afterPicture) };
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

export interface MultiProfileReport {
  url: string;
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
  return withBrowser(url, async (open, guard) => {
    const reports: ProfileReport[] = [];
    for (const { name, viewport, colorScheme = "light", reducedMotion = "no-preference" } of profiles) {
      const page = await open({ viewport, colorScheme, reducedMotion });
      const audit = await page.evaluate(() => __loupe.audit());
      const findings = [...audit.findings, ...responsiveFindings([{ width: viewport.width, ...(await page.evaluate(() => __loupe.overflow())) }])];
      // Only when less motion was asked for. Otherwise an animation is not a fault.
      if (reducedMotion === "reduce") findings.push(...reducedMotionFindings(await page.evaluate(() => __loupe.runningAnimations())));
      const picture = screenshots ? { screenshot: `data:image/png;base64,${(await page.screenshot()).toString("base64")}` } : {};
      reports.push({ profile: name, ...audit, notChecked: [...audit.notChecked, ...refusals(guard.refused)], findings, ...picture });
      await page.context().close();
    }
    return { url, profiles: reports, delta: profileDelta(reports) };
  });
}

function refusals(refused: readonly string[]): string[] {
  const hosts = [...new Set(refused)];
  return hosts.length ? [`Parts of the page from ${hosts.join(", ")}, which loupe will not open.`] : [];
}

function projectSystem(projectRoot: string, css: string): DesignSystem {
  return mergeDesignSystems(loadDesignSystem(projectRoot) ?? {}, tokensFromCss(css));
}

function usedProperties(css: string): string[] {
  try {
    return Object.keys(analyzeCss(css).properties.unique);
  } catch {
    return [];
  }
}

// The text of every stylesheet the page can read. Ones from other sites are closed to it.
function collectCss(): string {
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css += `${rule.cssText}\n`;
    } catch {
      continue;
    }
  }
  return css;
}
