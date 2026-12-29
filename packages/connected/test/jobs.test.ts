import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJobs, type JobEvent } from "../src/jobs";
import { useFakeAgents, type FakeAgents } from "./helpers/fake-agents";

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), "loupe-jobs-")));
let agents: FakeAgents | undefined;
let stopAll = async (): Promise<void> => {};
afterEach(async () => (await stopAll(), agents?.restore(), (agents = undefined)));

function setup(script: string) {
  agents = useFakeAgents(script);
  const events: JobEvent[] = [];
  const jobs = createJobs((e) => events.push(e));
  stopAll = jobs.stopAll;
  const ended = async (n = 1): Promise<JobEvent[]> => {
    while (events.filter((e) => e.phase === "ended").length < n) await new Promise((r) => setTimeout(r, 20));
    return events.filter((e) => e.phase === "ended");
  };
  return { jobs, events, ended };
}

describe("one job per project folder", () => {
  it("runs one agent and refuses a second in the same folder, above it, or below it", async () => {
    const { jobs, ended } = setup("sleep 1");
    const dir = temp();
    mkdirSync(join(dir, "packages", "app"), { recursive: true });
    const inner = join(dir, "packages");
    expect(jobs.start("Claude Code", inner, "one")).toBeNull();
    for (const folder of [inner, dir, join(inner, "app")]) {
      expect(jobs.start("Codex", folder, "two")).toMatch(/Claude Code is already working in/);
    }
    expect(jobs.running()).toEqual([{ agent: "Claude Code", folder: inner }]);
    await ended();
    expect(agents!.starts()).toHaveLength(1);
    expect(jobs.running()).toEqual([]);
  });

  it("lets a different folder run at the same time, and the same folder again afterwards", async () => {
    const { jobs, ended } = setup("true");
    const [a, b] = [temp(), temp()];
    expect(jobs.start("Claude Code", a, "x")).toBeNull();
    expect(jobs.start("Claude Code", b, "x")).toBeNull();
    await ended(2);
    expect(jobs.start("Claude Code", a, "x")).toBeNull();
    await ended(3);
    expect(agents!.starts()).toHaveLength(3);
  });

  it("stops the job in a folder and frees it", async () => {
    const { jobs, ended } = setup("sleep 30");
    const dir = temp();
    jobs.start("Codex", dir, "x");
    jobs.stop(dir);
    expect((await ended())[0]).toMatchObject({ end: "stopped", folder: dir });
    expect(jobs.running()).toEqual([]);
  });

  it("can wait until every agent has really ended, even one that ignores the first signal", async () => {
    const { jobs, ended } = setup("trap '' TERM; echo ready; while true; do sleep 0.2; done");
    jobs.start("Claude Code", temp(), "x");
    await new Promise((r) => setTimeout(r, 1000));
    await jobs.stopAll();
    expect(jobs.running()).toEqual([]);
    expect((await ended())[0]).toMatchObject({ end: "stopped" });
  });

  it("reports an agent that cannot be started, frees the folder, and lets the others go on", async () => {
    const { jobs, ended } = setup("sleep 1");
    const [a, b] = [temp(), temp()];
    jobs.start("Claude Code", a, "x");
    jobs.start("Codex", b, "a null character: \0");
    expect((await ended())[0]).toMatchObject({ folder: b, end: "failed", message: expect.stringMatching(/codex could not be started/) });
    expect(jobs.running()).toEqual([{ agent: "Claude Code", folder: a }]);
    expect(jobs.start("Codex", b, "fine")).toBeNull();
    await ended(3);
  });

  it("says finished, with the files that changed while it ran", async () => {
    const { jobs, ended } = setup('echo new > "made by agent.css"');
    const dir = temp();
    execFileSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "mine.css"), "edited before");
    jobs.start("Claude Code", dir, "x");
    expect((await ended())[0]).toEqual({ phase: "ended", agent: "Claude Code", folder: dir, end: "finished", files: ["made by agent.css"] });
  });

  it("says when nothing changed, and when it cannot tell", async () => {
    const { jobs, ended } = setup("true");
    const [repo, plain] = [temp(), temp()];
    execFileSync("git", ["init", "-q"], { cwd: repo });
    jobs.start("Claude Code", repo, "x");
    expect((await ended())[0]).toMatchObject({ end: "finished", files: [] });
    jobs.start("Claude Code", plain, "x");
    expect((await ended(2))[1]).toMatchObject({ end: "finished", files: null });
  });
});
