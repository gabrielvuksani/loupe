import { describe, expect, it } from "vitest";
import type { Audit, ElementPacket, Finding } from "@loupe/engine";
import { popoverHtml } from "../entrypoints/lib/popover-view";
import { PREVIEW_SAYS } from "../entrypoints/lib/preview";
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
const found = { url: "https://x.test/a?b=1#c", check: "p-1" as const };
const page = (over: Partial<Audit> = {}, before?: number): Result => ({ kind: "page", audit: audit(over), address: found.url, before, ...found });
const element = (over: Partial<ElementPacket> = {}): Result => ({ kind: "element", packet: packet(over), pick: "p1", ...found });
const offline = { connected: false, agent: "Codex", isShared: false };
const online = { connected: true, agent: "Codex", isShared: true };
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

  it("says what was not checked, and does not call that no problems", () => {
    const text = (over: Partial<ElementPacket>): string => read(popoverHtml({ packet: packet({ findings: [], ...over }) }, false));
    expect(text({ score: 100 })).toMatch(/No problems found here/);
    expect(text({ score: 100, notChecked: ["Contrast of 1 piece of text."] })).toMatch(/Not checked Contrast of 1 piece of text\. Nothing failed in what loupe could check/);
    expect(text({ score: null, notChecked: ["Accessibility, because the check did not run."] })).toMatch(/Not scored.*did not run\.$/);
    expect(read(popoverHtml({ packet: packet({ notChecked: ["1 embedded frame."] }) }, false))).toMatch(/1 embedded frame.*1 problem/);
  });

  it("says what came of a preview", () => {
    expect(read(popoverHtml({ packet: packet(), before: 88, said: PREVIEW_SAYS["still failing"] }, false))).toMatch(/Tried on the page, but it still fails/);
  });

  it("shows a picture only from a data address", () => {
    expect(popoverHtml({ packet: packet({ screenshot: "data:image/png;base64,QUJD" }) }, false)).toContain("<img");
    expect(popoverHtml({ packet: packet({ screenshot: "javascript:alert(1)" }) }, false)).not.toContain("<img");
  });

  it("says why there is no picture and where to add one, and has no button for it, since a page could steal the click", () => {
    const html = popoverHtml({ packet: packet({ noPicture: "typed" }) }, true);
    expect(read(html)).toContain("Something is typed on this page, so loupe took no picture by itself. The side panel can add one, when it is open.");
    expect(buttons(html)).toEqual(["close", "copy", "preview"]);
    expect(read(popoverHtml({ packet: packet({ noPicture: "failed" }) }, false))).toContain("Chrome could not take a picture when this was picked. The side panel can add one, when it is open.");
    expect(read(popoverHtml({ packet: packet({ screenshot: "data:image/png;base64,AA" }) }, true))).not.toMatch(/took no picture|could not take/);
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
  it("labels its button for exactly what it does", () => {
    expect(buttons(resultHtml(page(), offline))).toContain("copy");
    expect(buttons(resultHtml(page(), offline))).not.toContain("send");
    expect(buttons(resultHtml(page(), online))).toContain("send");
    expect(buttons(resultHtml(page(), online))).not.toContain("copy");
    expect(read(resultHtml(element(), online))).toMatch(/Send to Codex/);
    expect(read(resultHtml(element(), offline))).toMatch(/Copy for your agent/);
  });

  it("lists every place, grouped by problem", () => {
    const html = resultHtml(page({ findings: Array.from({ length: 12 }, (_, i) => finding({ selector: `#n${i}`, label: `img#n${i}` })) }), offline);
    expect(read(html)).toMatch(/12 places/);
    for (let i = 0; i < 12; i++) expect(html).toContain(`#n${i}`);
  });

  it("keeps two severities of one problem apart, in either order", () => {
    const places = [finding({ selector: "#a", label: "p#a", severity: "medium", message: "3.07:1" }), finding({ selector: "#b", label: "p#b", severity: "high", message: "1.91:1" })];
    for (const findings of [places, [...places].reverse()]) {
      const text = read(resultHtml(page({ findings }), offline));
      expect(text).toMatch(/Medium Low text contrast p#a 3\.07:1/);
      expect(text).toMatch(/High Low text contrast p#b 1\.91:1/);
      expect(text).toMatch(/1 kind of problem in 2 places/);
    }
    const many = [...Array(5).fill(places[0]), ...Array(5).fill(places[1])];
    const keys = [...resultHtml(page({ findings: many }), offline).matchAll(/<details data-key="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(keys).size).toBe(2);
  });

  it("shows where an earlier page was, also for a file on this computer", () => {
    const earlier = (url: string): string => read(resultHtml({ ...page(), url, earlier: true } as Result, offline)).match(/earlier page \((.*?)\)\./)![1]!;
    expect(earlier("file:///Users/me/a%20b.html#/two")).toBe("/Users/me/a%20b.html#/two");
    expect(earlier("https://x.test/a?b=1#c")).toBe("/a?b=1");
  });

  it("does not call a clean result a pass, and lists what was not checked", () => {
    const text = read(resultHtml(page({ findings: [], score: 100, notChecked: ["2 embedded frames."] }), offline));
    expect(text).toMatch(/Not checked.*2 embedded frames.*Nothing failed in what loupe could check/);
    expect(text).not.toMatch(/passes|No accessibility failures/i);
    expect(read(resultHtml(page({ findings: [], score: 100 }), offline))).toMatch(/No accessibility failures found in 40 elements/);
  });

  it("marks what is from an earlier page, and offers nothing that would act on this one", () => {
    for (const result of [page(), element()]) {
      const html = resultHtml({ ...result, earlier: true } as Result, offline);
      expect(read(html)).toMatch(/from an earlier page \(\/a\?b=1\)\. Check again/);
      expect(read(html)).not.toMatch(/This page \d/);
      expect(buttons(html)).toEqual(["copy"]);
    }
  });

  it("draws nothing a report could smuggle in", () => {
    const evil = `"><iframe src="https://x.test/phish"></iframe>`;
    const bad = finding({ severity: evil as "high", ruleId: evil, title: evil, message: evil, selector: evil, label: evil, fix: { changes: [{ property: evil, from: evil, to: evil }], rationale: evil } });
    const report = { url: evil, notices: [evil], profiles: [{ ...audit({ findings: [bad], score: evil as unknown as number, checked: evil as unknown as number, notChecked: [evil] }), profile: evil }], delta: { common: Array(5).fill(bad), divergent: [{ ...bad, in: [evil], notIn: [] }] } };
    for (const result of [{ kind: "responsive", url: found.url, report }, page({ ...report.profiles[0] }), page({ findings: [], checked: evil as unknown as number }), element({ findings: [bad], notChecked: [evil], tag: evil, label: evil })] as Result[]) {
      expect(resultHtml(result, online)).not.toContain("<iframe");
    }
    expect(jobHtml({ agent: evil, folder: evil, log: evil, phase: "ended", end: "failed", message: evil, files: [evil] })).not.toContain("<iframe");
  });

  it("says when sizes and themes were checked on another page than was asked for, or only in part", () => {
    const profiles = [{ profile: "phone", ...audit({ findings: [], score: 100, notChecked: ["1 embedded frame."] }) }];
    const text = read(resultHtml({ kind: "responsive", url: found.url, report: { url: "", notices: ["The server answered with error 404."], profiles, delta: { common: [], divergent: [] } } }, online));
    expect(text).toMatch(/Is this the right page\? The server answered with error 404/);
    expect(text).toMatch(/Not checked 1 embedded frame.*Nothing failed in what loupe could check/);
    expect(text).not.toMatch(/No failures found/);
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
    const shared = read(resultHtml({ kind: "responsive", url: found.url, report: { url: "", notices: [], profiles, delta: { common: [finding(), note], divergent: [] } } }, online));
    expect(shared).toMatch(/Everywhere.*Low text contrast/);
    expect(shared).not.toMatch(/No failures/);
    expect(shared).not.toMatch(/Long lines/);
    // These can come from another size or theme, so there is nothing here to preview them on.
    expect(buttons(resultHtml({ kind: "responsive", url: found.url, report: { url: "", notices: [], profiles, delta: { common: [finding()], divergent: [] } } }, online))).toEqual(["locate"]);
    const some = read(resultHtml({ kind: "responsive", url: found.url, report: { url: "", notices: [], profiles, delta: { common: [], divergent: [{ ...finding(), in: ["phone dark"], notIn: ["desktop light"] }] } } }, online));
    expect(some).toMatch(/Depends on the size or theme.*phone dark/);
    const clean = read(resultHtml({ kind: "responsive", url: found.url, report: { url: "", notices: [], profiles: profiles.map((p) => ({ ...p, findings: [], score: 100 })), delta: { common: [], divergent: [] } } }, online));
    expect(clean).toMatch(/No failures.*desktop light.*phone dark/);
  });

  it("has a way forward in every other state", () => {
    expect(read(resultHtml({ kind: "empty" }, offline))).toMatch(/Scan the page/);
    expect(read(resultHtml({ kind: "loading", text: "Checking the page" }, offline))).toBe("Checking the page");
    expect(read(resultHtml({ kind: "problem", title: "loupe can't check this page", detail: "Open a normal website." }, offline))).toMatch(/Open a normal website/);
  });
});

describe("the picture in the panel", () => {
  const PICTURE = "data:image/png;base64,AA";
  const summary = (over: Partial<ElementPacket>, more: Partial<Extract<Result, { kind: "element" }>> = {}, mode: Mode = online): string =>
    resultParts({ ...(element(over) as Extract<Result, { kind: "element" }>), ...more }, mode).summary;

  it("asks before it takes one when something is typed, and says so when Chrome could not", () => {
    for (const mode of [online, offline]) {
      expect(read(summary({ noPicture: "typed" }, {}, mode))).toContain("No picture yet. Something is typed on this page, and a picture would show it. Add a picture");
      expect(read(summary({ noPicture: "failed" }, {}, mode))).toContain("No picture yet. Chrome could not take one when this was picked. Add a picture");
      expect(buttons(summary({ noPicture: "typed" }, {}, mode))).toEqual(["add-picture"]);
    }
  });

  it("cannot be asked twice while one is being taken, and keeps the keyboard where it is", () => {
    const html = summary({ noPicture: "typed" }, { isAdding: true });
    expect(read(html)).toMatch(/Taking a picture$/);
    expect(html).toMatch(/data-key="picture" aria-disabled="true"/);
    expect(html).not.toMatch(/ disabled/);
  });

  it("shows one that was added, says who gets it, and can take it out", () => {
    const shared = summary({ noPicture: "typed" }, { added: PICTURE });
    expect(shared).toContain(`src="${PICTURE}"`);
    expect(read(shared)).toMatch(/An agent that asks gets this picture, as you see it\. Take it out , the picture$/);
    expect(buttons(shared)).toEqual(["drop-picture"]);
    const alone = read(summary({ noPicture: "typed" }, { added: PICTURE }, offline));
    expect(alone).toContain("Only you see this picture, and copying leaves it out.");
    expect(alone).not.toContain("An agent that asks gets this picture");
    // Connected, and what an agent gets was picked in another tab since.
    const unshared = read(summary({ noPicture: "typed" }, { added: PICTURE }, { ...online, isShared: false }));
    expect(unshared).toContain("Only you see this picture, and copying leaves it out. To share it with an agent, pick this element again.");
  });

  it("says nothing about one that came by itself, or about an earlier page", () => {
    expect(summary({ screenshot: PICTURE })).not.toMatch(/picture|<img/i);
    for (const more of [{ earlier: true }, { earlier: true, added: PICTURE }]) {
      expect(summary({ noPicture: "typed" }, more) + summary({ screenshot: PICTURE }, more)).not.toMatch(/add-picture|drop-picture|<img/);
    }
  });

  it("draws nothing but a picture, and escapes its name", () => {
    expect(summary({ noPicture: "typed" }, { added: "https://x.test/spy.png" })).not.toContain("<img");
    expect(summary({ noPicture: "typed" }, { added: `${PICTURE}" onerror="alert(1)` })).toContain(`src="${PICTURE}&quot; onerror=&quot;alert(1)"`);
    expect(summary({ noPicture: "typed", label: `"><b id=x>` }, { added: PICTURE })).not.toContain("<b id=x>");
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
      resultHtml(page({ findings: [finding(), note] }, 60), online),
      resultHtml(element({ findings: [] }), offline),
      jobHtml({ agent: "Codex", folder: "/x", log: "", phase: "running" }),
    ].map(read).join(" ");
    expect(everything).not.toMatch(/dispatch|a11y|the lens|bridge|climb|taste|issue\(s\)/i);
  });
});
