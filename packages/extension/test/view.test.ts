import { describe, expect, it } from "vitest";
import type { Audit, ElementPacket, Finding } from "@loupe/engine";
import { popoverHtml } from "../entrypoints/lib/popover-view";
import { jobHtml, resultParts, type Mode, type Result } from "../entrypoints/lib/panel-view";

const finding = (over: Partial<Finding> = {}): Finding => ({
  ruleId: "contrast",
  title: "Low text contrast",
  category: "a11y",
  severity: "high",
  selector: "main > button",
  label: "button.ghost",
  message: "Text contrast is 1.9:1.",
  fix: { changes: [{ property: "color", from: "#aaa", to: "#555" }], rationale: "passes" },
  ...over,
});
const note = finding({ ruleId: "line-length", title: "Long lines", category: "note", severity: "low", fix: undefined });
const audit = (over: Partial<Audit> = {}): Audit => ({ findings: [finding()], score: 88, checked: 40, notChecked: [], ...over });
const packet = (over: Partial<ElementPacket> = {}): ElementPacket => ({ ...audit(), selector: "main > button", label: "button.ghost", tag: "button", text: "Tour", styles: {}, a11y: { role: "button", name: "Tour" }, ...over });
const offline = { connected: false, agent: "Codex" };
const online = { connected: true, agent: "Codex" };
const resultHtml = (result: Result, mode: Mode): string => Object.values(resultParts(result, mode)).join(" ");
// What a person reads: no tags, no hidden markup.
const read = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*data-do="([\w-]+)"/g)].map((m) => m[1]!);

describe("the popover", () => {
  it("never offers to send, in either mode", () => {
    for (const connected of [false, true]) {
      const html = popoverHtml({ packet: packet() }, connected);
      expect(buttons(html)).toEqual(["close", "copy", "preview"]);
    }
    expect(read(popoverHtml({ packet: packet() }, true))).toMatch(/side panel/);
  });

  it("offers a preview only for a failure loupe can fix", () => {
    expect(buttons(popoverHtml({ packet: packet({ findings: [finding({ fix: undefined }), note] }) }, false))).not.toContain("preview");
  });

  it("escapes everything that comes from the page", () => {
    const evil = `"><img src=x onerror=alert(1)>`;
    const html = popoverHtml({ packet: packet({ label: evil, text: evil, tag: "b", a11y: { role: evil, name: evil }, findings: [finding({ message: evil, title: evil, label: evil, selector: "other" })] }) }, true);
    expect(html).not.toContain("<img");
  });

  it("shows a picture only from a data address", () => {
    expect(popoverHtml({ packet: packet({ screenshot: "data:image/png;base64,QUJD" }) }, false)).toContain("<img");
    expect(popoverHtml({ packet: packet({ screenshot: "javascript:alert(1)" }) }, false)).not.toContain("<img");
  });

  it("says how serious each problem is in words, and shows a better score after a preview", () => {
    expect(read(popoverHtml({ packet: packet() }, false))).toMatch(/High.*Low text contrast/);
    expect(read(popoverHtml({ packet: packet({ score: 100 }), before: 88 }, false))).toMatch(/88 .* 100/);
  });

  it("has a state for checking and for a check that failed", () => {
    expect(read(popoverHtml({ checking: "button.ghost" }, false))).toMatch(/button\.ghost.*Checking/);
    expect(read(popoverHtml({ checking: "button.ghost", problem: "Reload the page." }, false))).toMatch(/Reload the page/);
  });
});

describe("the panel's result", () => {
  const page = (over: Partial<Audit> = {}, before?: number): Result => ({ kind: "page", audit: audit(over), url: "https://x.test/", before });

  it("labels its button for exactly what it does", () => {
    expect(buttons(resultHtml(page(), offline))).toContain("copy");
    expect(buttons(resultHtml(page(), offline))).not.toContain("send");
    expect(buttons(resultHtml(page(), online))).toContain("send");
    expect(buttons(resultHtml(page(), online))).not.toContain("copy");
    expect(read(resultHtml({ kind: "element", packet: packet() }, online))).toMatch(/Send to Codex/);
    expect(read(resultHtml({ kind: "element", packet: packet() }, offline))).toMatch(/Copy for your agent/);
  });

  it("lists every place, grouped by problem", () => {
    const html = resultHtml(page({ findings: Array.from({ length: 12 }, (_, i) => finding({ selector: `#n${i}`, label: `img#n${i}` })) }), offline);
    expect(read(html)).toMatch(/12 places/);
    for (let i = 0; i < 12; i++) expect(html).toContain(`#n${i}`);
  });

  it("does not call a clean result a pass, and lists what was not checked", () => {
    const text = read(resultHtml(page({ findings: [], score: 100, notChecked: ["2 embedded frames."] }), offline));
    expect(text).toMatch(/No accessibility failures found in 40 elements/);
    expect(text).toMatch(/Not checked.*2 embedded frames/);
    expect(text).not.toMatch(/passes/i);
  });

  it("says so when the check did not run, instead of showing a clean page", () => {
    const text = read(resultHtml(page({ findings: [], score: null, notChecked: ["Accessibility, because the check did not run (x)."] }), offline));
    expect(text).toMatch(/Not scored/);
    expect(text).not.toMatch(/No accessibility failures/);
  });

  it("shows a score change only when there is one, and does not dress up a drop", () => {
    expect(resultHtml(page({}, 60), offline)).toContain("better");
    expect(resultHtml(page({}, 95), offline)).not.toContain("better");
    expect(read(resultHtml(page({}, 88), offline))).not.toMatch(/88 .* 88/);
  });

  it("shows shared failures in the responsive result, not only the differences", () => {
    const profiles = ["desktop light", "phone dark"].map((profile) => ({ profile, ...audit() }));
    const shared = read(resultHtml({ kind: "responsive", report: { url: "https://x.test/", profiles, delta: { common: [finding(), note], divergent: [] } } }, online));
    expect(shared).toMatch(/Everywhere.*Low text contrast/);
    expect(shared).not.toMatch(/No failures/);
    expect(shared).not.toMatch(/Long lines/);
    // These can come from another size or theme, so there is nothing here to preview them on.
    expect(buttons(resultHtml({ kind: "responsive", report: { url: "", profiles, delta: { common: [finding()], divergent: [] } } }, online))).toEqual(["locate"]);
    const some = read(resultHtml({ kind: "responsive", report: { url: "", profiles, delta: { common: [], divergent: [{ ...finding(), in: ["phone dark"], notIn: ["desktop light"] }] } } }, online));
    expect(some).toMatch(/Only in some.*phone dark/);
    const clean = read(resultHtml({ kind: "responsive", report: { url: "", profiles: profiles.map((p) => ({ ...p, findings: [], score: 100 })), delta: { common: [], divergent: [] } } }, online));
    expect(clean).toMatch(/No failures.*desktop light.*phone dark/);
  });

  it("has a way forward in every other state", () => {
    expect(read(resultHtml({ kind: "empty" }, offline))).toMatch(/Scan the page/);
    expect(read(resultHtml({ kind: "loading", text: "Checking the page" }, offline))).toBe("Checking the page");
    expect(read(resultHtml({ kind: "problem", title: "loupe can't check this page", detail: "Open a normal website." }, offline))).toMatch(/Open a normal website/);
  });
});

describe("the agent's job", () => {
  const job = { agent: "Codex", folder: "/code/app", log: "" };
  it("can be stopped while it runs, and not after", () => {
    expect(buttons(jobHtml({ ...job, phase: "running" }))).toEqual(["stop"]);
    expect(buttons(jobHtml({ ...job, phase: "ended", end: "finished", files: [] }))).toEqual([]);
  });

  it("says finished, not applied, and what changed", () => {
    expect(read(jobHtml({ ...job, phase: "ended", end: "finished", files: ["a.css", "new file.tsx"] }))).toMatch(/Codex finished.*2 files changed while it ran.*a\.css.*new file\.tsx/);
    expect(read(jobHtml({ ...job, phase: "ended", end: "finished", files: [] }))).toMatch(/No files changed/);
    expect(read(jobHtml({ ...job, phase: "ended", end: "finished", files: null }))).toMatch(/cannot list/);
    expect(read(jobHtml({ ...job, phase: "ended", end: "failed", message: "codex ended with an error (code 3).", files: [] }))).toMatch(/did not finish.*code 3/);
    expect(read(jobHtml({ ...job, phase: "ended", end: "stopped", files: ["a.css"] }))).toMatch(/stopped.*a\.css/);
  });
});

describe("plain words", () => {
  it("uses none of the old jargon", () => {
    const everything = [
      popoverHtml({ packet: packet() }, true),
      resultHtml({ kind: "page", audit: audit({ findings: [finding(), note] }), url: "", before: 60 }, online),
      resultHtml({ kind: "element", packet: packet({ findings: [] }) }, offline),
      jobHtml({ agent: "Codex", folder: "/x", log: "", phase: "running" }),
    ].map(read).join(" ");
    expect(everything).not.toMatch(/dispatch|a11y|the lens|bridge|climb|taste|issue\(s\)/i);
  });
});
