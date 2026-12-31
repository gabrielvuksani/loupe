import { describe, it, expect } from "vitest";
import { systemFindings, systemPageFindings, tokensFromCss, mergeDesignSystems } from "../src/system";
import type { DesignSystem } from "../src/system";
import type { Finding, PageSnapshot } from "../src/types";

// The color a note names as the nearest one.
const nearestIn = (f: Finding): string => f.message.match(/Nearest token is (.+?)\. Before/)![1]!;

const system: DesignSystem = {
  fontSizes: [12, 14, 16, 20, 24, 32],
  colors: ["#111827", "#2563eb", "#ffffff"],
};

describe("systemFindings: conformance to the project's authored tokens", () => {
  it("flags a font size off the authored type scale with the nearest-token fix", () => {
    const f = systemFindings({ selector: "p.lede", tag: "p", styles: { fontSize: "17px" } }, system).find(
      (x) => x.ruleId === "system-font-size",
    );
    expect(f).toBeDefined();
    expect(f?.category).toBe("note");
    expect(f?.fix?.changes[0]?.property).toBe("font-size");
    expect(f?.fix?.changes[0]?.to).toBe("16px");
  });

  it("does not flag a font size that sits on the scale", () => {
    const findings = systemFindings({ selector: "p", tag: "p", styles: { fontSize: "16px" } }, system);
    expect(findings.find((x) => x.ruleId === "system-font-size")).toBeUndefined();
  });

  it("names the nearest palette color for a color outside it, and offers no change to it", () => {
    const f = systemFindings(
      { selector: "p.note", tag: "p", styles: { color: "rgb(58, 58, 58)" } },
      system,
    ).find((x) => x.ruleId === "system-color");
    expect(f?.message).toMatch(/^color rgb\(58, 58, 58\) is not in your palette\. Nearest token is #111827\. .*can still be read/);
    expect(f?.fix).toBeUndefined();
  });

  it("does not flag a color that is already a palette token", () => {
    const findings = systemFindings(
      { selector: "a", tag: "a", styles: { color: "rgb(37, 99, 235)" } },
      system,
    );
    expect(findings.find((x) => x.ruleId === "system-color")).toBeUndefined();
  });

  it("returns nothing when no tokens are provided", () => {
    expect(systemFindings({ selector: "p", tag: "p", styles: { fontSize: "17px", color: "rgb(58,58,58)" } }, {})).toEqual([]);
  });
});

describe("systemFindings: colors written in oklch", () => {
  const modern: DesignSystem = { colors: ["oklch(60% 0.18 260)", "#fff"] };

  it("suggests the nearest token even when it is written in oklch", () => {
    const [f] = systemFindings({ selector: "p", tag: "p", styles: { color: "rgb(0, 0, 160)" } }, modern);
    expect(nearestIn(f!)).toBe("oklch(60% 0.18 260)");
  });

  it("accepts the same color written another way", () => {
    expect(systemFindings({ selector: "p", tag: "p", styles: { color: "oklch(0.6 0.18 260)" } }, modern)).toEqual([]);
  });
});

describe("systemFindings: see-through colors", () => {
  const colorOf = (color: string, colors: string[]) => systemFindings({ selector: "p", tag: "p", styles: { color } }, { colors }).map(nearestIn);

  it("never offers one as the color of text, or takes one for a match", () => {
    expect(colorOf("rgb(210, 214, 220)", ["#14171f", "rgba(255,255,255,.1)", "#e8b54a"])).toEqual(["#e8b54a"]);
    expect(colorOf("rgb(40, 40, 40)", ["transparent", "#2563eb"])).toEqual(["#2563eb"]);
    expect(colorOf("rgb(51, 51, 51)", ["#0000", "#ffffff"])).toEqual(["#ffffff"]);
    // White text is not in the palette because of a line that is 10% white.
    expect(colorOf("rgb(255, 255, 255)", ["rgba(255,255,255,.1)", "#14171f"])).toEqual(["#14171f"]);
    expect(colorOf("rgb(40, 40, 40)", ["rgba(0,0,0,.5)"])).toEqual([]);
  });

  it("knows a design system's own see-through text, such as Material's", () => {
    const material = ["rgba(0,0,0,.87)", "rgba(0,0,0,.6)", "#1976d2"];
    expect(colorOf("rgba(0, 0, 0, 0.87)", material)).toEqual([]);
    expect(colorOf("rgba(0, 0, 0, 0.6)", material)).toEqual([]);
    expect(colorOf("rgba(0, 0, 0, 0.3)", material)).toEqual(["#1976d2"]);
    // A solid token with some of it taken away, like Tailwind's text-black/60.
    expect(colorOf("rgba(0, 0, 0, 0.6)", ["#000", "#1976d2"])).toEqual([]);
  });

  it("has nothing to say about text without a color of its own, such as text cut out of a gradient", () => {
    expect(colorOf("rgba(0, 0, 0, 0)", ["#14171f"])).toEqual([]);
  });
});

describe("Tailwind v4: one --spacing value is a step, not a scale", () => {
  const page = { fontFamilies: [], fontSizesPx: [], fontWeights: [], textColors: [] };
  const sys = tokensFromCss(":root, :host { --spacing: 0.25rem; }");

  it("accepts multiples and half steps", () => {
    expect(systemPageFindings({ ...page, spacings: [2, 4, 6, 8, 12, 16, 24] }, sys)).toEqual([]);
  });

  it("still notes a value off the step", () => {
    expect(systemPageFindings({ ...page, spacings: [8, 13] }, sys)[0]?.message).toMatch(/13px/);
  });
});

describe("systemPageFindings: spacing conformance to the authored scale", () => {
  const sys: DesignSystem = { spacing: [4, 8, 12, 16, 24, 32] };
  const base: PageSnapshot = {
    fontFamilies: [],
    fontSizesPx: [],
    fontWeights: [],
    textColors: [],
    spacings: [],
  };

  it("flags spacing values off the authored spacing scale and names them", () => {
    const f = systemPageFindings({ ...base, spacings: [8, 13, 16, 17] }, sys).find(
      (x) => x.ruleId === "system-spacing",
    );
    expect(f).toBeDefined();
    expect(f?.category).toBe("note");
    expect(f?.message).toMatch(/13px/);
    expect(f?.message).toMatch(/17px/);
  });

  it("does not flag when every spacing sits on the scale", () => {
    expect(systemPageFindings({ ...base, spacings: [8, 16, 24] }, sys)).toEqual([]);
  });

  it("returns nothing when no spacing tokens are declared", () => {
    expect(systemPageFindings({ ...base, spacings: [13, 17] }, {})).toEqual([]);
  });
});

describe("systemPageFindings: font-family conformance to the authored set", () => {
  const base: PageSnapshot = {
    fontFamilies: [],
    fontSizesPx: [],
    fontWeights: [],
    textColors: [],
    spacings: [],
  };
  const sys: DesignSystem = { fontFamilies: ["Inter", "Fraunces"] };

  it("flags a font family not in the authored set", () => {
    const f = systemPageFindings({ ...base, fontFamilies: ["Inter", "Georgia"] }, sys).find(
      (x) => x.ruleId === "system-font-family",
    );
    expect(f).toBeDefined();
    expect(f?.message).toMatch(/Georgia/);
  });

  it("does not flag when every family is authored, case-insensitively", () => {
    const findings = systemPageFindings({ ...base, fontFamilies: ["inter", "Fraunces"] }, sys);
    expect(findings.find((x) => x.ruleId === "system-font-family")).toBeUndefined();
  });

  it("never flags generic families like system-ui or sans-serif", () => {
    const findings = systemPageFindings(
      { ...base, fontFamilies: ["Inter", "system-ui", "sans-serif"] },
      sys,
    );
    expect(findings.find((x) => x.ruleId === "system-font-family")).toBeUndefined();
  });

  it("returns nothing when no font-family tokens are declared", () => {
    const findings = systemPageFindings({ ...base, fontFamilies: ["Georgia"] }, {});
    expect(findings.find((x) => x.ruleId === "system-font-family")).toBeUndefined();
  });
});

describe("tokensFromCss: discover tokens from CSS custom properties", () => {
  const css = `:root {
    --color-primary: #2563eb;
    --ink: rgb(17, 24, 39);
    --text-lg: 18px;
    --font-size-base: 1rem;
    --space-4: 16px;
    --gap-sm: 8px;
    --radius: 12px;
    --shadow: 0 1px 2px rgba(0,0,0,.1);
  }`;

  it("pulls colors regardless of the property name", () => {
    const sys = tokensFromCss(css);
    expect(sys.colors).toContain("#2563eb");
    expect(sys.colors).toContain("rgb(17, 24, 39)");
  });

  it("pulls font sizes from font/text named lengths, converting rem to px", () => {
    const sys = tokensFromCss(css);
    expect(sys.fontSizes).toContain(18);
    expect(sys.fontSizes).toContain(16); // 1rem
  });

  it("pulls spacing from space/gap named lengths", () => {
    const sys = tokensFromCss(css);
    expect(sys.spacing).toContain(16);
    expect(sys.spacing).toContain(8);
  });

  it("does not miscategorize a radius length as font size or spacing", () => {
    const sys = tokensFromCss(css);
    expect(sys.fontSizes).not.toContain(12);
    expect(sys.spacing).not.toContain(12);
  });

  it.each([[16, 22.4, 4], [10, 14, 2.5]])("reads rem as it is on a page where 1rem is %ipx", (rootPx, text, step) => {
    const sys = tokensFromCss(":root { --text-sm: 1.4rem; --spacing: 0.25rem; }", rootPx);
    expect(sys).toEqual({ fontSizes: [text], spacingStep: step });
    const onPage = { selector: "p", tag: "p", styles: { fontSize: `${text}px` } };
    expect(systemFindings(onPage, sys)).toEqual([]);
    const page = { fontFamilies: [], fontSizesPx: [], fontWeights: [], textColors: [], spacings: [step, step * 1.5, step * 3] };
    expect(systemPageFindings(page, sys)).toEqual([]);
    expect(systemPageFindings({ ...page, spacings: [step * 3.2] }, sys)).toHaveLength(1);
  });

  it("does not read a bare number as a color", () => {
    const sys = tokensFromCss(":root { --font-weight-bold: 700; --z-modal: 1000; --leading: 160; --grade: bad; --red-900: #7f1d1d; --ink: oklch(0.2 0 0); }");
    expect(sys.colors).toEqual(["#7f1d1d", "oklch(0.2 0 0)"]);
    expect(systemFindings({ selector: "p", tag: "p", styles: { color: "rgb(130, 10, 10)" } }, { colors: ["700", "#fff"] }).map(nearestIn)).toEqual(["#fff"]);
  });

  it("returns an empty system for CSS with no usable custom properties", () => {
    expect(tokensFromCss("body { color: red; }")).toEqual({});
  });
});

describe("mergeDesignSystems: union token sources", () => {
  it("unions each category and dedupes, dropping empties", () => {
    const merged = mergeDesignSystems(
      { colors: ["#111"], fontSizes: [12] },
      { colors: ["#111", "#222"], spacing: [8] },
    );
    expect(merged.colors).toEqual(["#111", "#222"]);
    expect(merged.fontSizes).toEqual([12]);
    expect(merged.spacing).toEqual([8]);
  });

  it("returns an empty system when every source is empty", () => {
    expect(mergeDesignSystems({}, {})).toEqual({});
  });
});
