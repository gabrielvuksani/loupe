import { describe, it, expect } from "vitest";
import { responsiveFindings } from "../src/responsive";

describe("responsiveFindings", () => {
  it("flags horizontal overflow at a viewport width and names the worst element", () => {
    const findings = responsiveFindings([
      {
        width: 375,
        documentWidth: 412,
        overflow: [
          { selector: "main > table", label: "table.wide-table", overflowBy: 37 },
          { selector: "main > div", label: "div.hero", overflowBy: 5 },
        ],
      },
      { width: 1280, documentWidth: 1280, overflow: [] },
    ]);
    expect(findings).toHaveLength(1);
    const f = findings[0]!;
    expect(f.ruleId).toBe("responsive-overflow");
    expect(f.category).toBe("responsive");
    expect(f.severity).toBe("high");
    expect(f.message).toMatch(/375/);
    expect(f.message).toMatch(/table\.wide-table/);
    expect(f.selector).toBe("main > table");
  });

  it("says so when a page scrolls sideways and nothing was found that makes it", () => {
    const [f] = responsiveFindings([{ width: 375, documentWidth: 412, overflow: [] }]);
    expect(f!.label).toBe("Whole page");
    expect(f!.message).toBe("At 375px wide the page is 412px, so it scrolls sideways by 37px. loupe could not find what sticks out.");
  });

  it("stays quiet when every viewport fits, within a 1px rounding tolerance", () => {
    const findings = responsiveFindings([
      { width: 375, documentWidth: 375, overflow: [] },
      { width: 1280, documentWidth: 1281, overflow: [] },
    ]);
    expect(findings).toHaveLength(0);
  });
});
