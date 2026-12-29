import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentCommand, augmentedPath, isAgent, projectFolder, run } from "../src/agents";
import { changedFiles, snapshotFolder } from "../src/changed-files";
import { useFakeAgents, type FakeAgents } from "./helpers/fake-agents";

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), "loupe-agent-test-")));
let agents: FakeAgents | undefined;
afterEach(() => (agents?.restore(), (agents = undefined)));

describe("which agent runs, and how", () => {
  it("knows three agents and nothing else", () => {
    for (const name of ["Claude Code", "Codex", "OpenCode"]) expect(isAgent(name)).toBe(true);
    for (const name of ["BogusAgent", "toString", "", undefined, 3]) expect(isAgent(name)).toBe(false);
  });

  it("starts each one without a terminal, allowed to edit files", () => {
    expect(agentCommand("Claude Code", "do it")).toEqual({ cmd: "claude", args: ["-p", "do it", "--permission-mode", "acceptEdits"] });
    expect(agentCommand("Codex", "do it")).toEqual({ cmd: "codex", args: ["exec", "--sandbox", "workspace-write", "do it"] });
    expect(agentCommand("OpenCode", "do it")).toEqual({ cmd: "opencode", args: ["run", "do it"] });
  });
});

describe("projectFolder", () => {
  it("accepts a folder, and opens ~ to the home folder", () => {
    const dir = temp();
    expect(projectFolder(dir)).toEqual({ folder: dir });
    expect(projectFolder(`  ${dir}/  `)).toEqual({ folder: dir });
    expect(projectFolder("~")).toEqual({ folder: realpathSync(homedir()) });
  });

  it("explains what is wrong with anything else", () => {
    const file = join(temp(), "file");
    writeFileSync(file, "");
    expect(projectFolder("/no/such/folder")).toMatchObject({ problem: expect.stringMatching(/no folder at \/no\/such\/folder/) });
    expect(projectFolder(file)).toMatchObject({ problem: expect.stringMatching(/is a file/) });
    expect(projectFolder("code/app")).toMatchObject({ problem: expect.stringMatching(/full path/) });
    expect(projectFolder("")).toMatchObject({ problem: expect.stringMatching(/project folder/i) });
  });
});

describe("run", () => {
  it("streams what the agent says and reports how it ended", async () => {
    agents = useFakeAgents("echo hello; echo oops >&2; exit 3");
    let said = "";
    const job = run(agentCommand("Claude Code", "the prompt"), temp(), (chunk) => (said += chunk));
    expect(await job.done).toEqual({ end: "failed", message: expect.stringMatching(/code 3/) });
    expect(said).toMatch(/hello/);
    expect(said).toMatch(/oops/);
    expect(agents.starts()).toHaveLength(1);
    expect(agents.prompt()).toContain("the prompt");
  });

  it("sends nothing to an agent that has already stopped", async () => {
    agents = useFakeAgents("sleep 30");
    const job = run(agentCommand("Claude Code", "x"), temp(), () => {});
    await expect.poll(() => agents!.starts().length).toBe(1);
    job.stop();
    expect(await job.done).toEqual({ end: "stopped" });
    // By then its number can belong to another program.
    const kill = vi.spyOn(process, "kill");
    await new Promise((r) => setTimeout(r, 3200));
    expect(kill.mock.calls).toEqual([]);
    kill.mockRestore();
  });

  it("stops the agent and everything it started", async () => {
    const dir = temp();
    // The agent starts a helper of its own that would write a file two seconds from now.
    agents = useFakeAgents(`(sleep 2; touch "${dir}/late") & sleep 30`);
    const job = run(agentCommand("Codex", "x"), dir, () => {});
    await new Promise((r) => setTimeout(r, 300));
    job.stop();
    expect(await job.done).toEqual({ end: "stopped" });
    await new Promise((r) => setTimeout(r, 2200));
    expect(() => realpathSync(join(dir, "late"))).toThrow();
  });

  it("is not over until everything it started has ended, even a helper that ignores the first signal", async () => {
    const dir = temp();
    agents = useFakeAgents(`(trap '' TERM; while true; do sleep 0.2; done) & echo $! > "${dir}/helper"; wait`);
    const job = run(agentCommand("Codex", "x"), dir, () => {});
    await expect.poll(() => existsSync(join(dir, "helper"))).toBe(true);
    const helper = Number(readFileSync(join(dir, "helper"), "utf8"));
    await new Promise((r) => setTimeout(r, 300));
    job.stop();
    expect(await job.done).toEqual({ end: "stopped" });
    // Well under the 3 seconds after which it would be killed anyway.
    const alive = (): boolean => {
      try {
        return process.kill(helper, 0);
      } catch {
        return false;
      }
    };
    await expect.poll(alive, { timeout: 1000 }).toBe(false);
  });

  it("gives an agent 30 minutes", async () => {
    agents = useFakeAgents("sleep 60");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let ending: unknown;
      void run(agentCommand("Codex", "x"), temp(), () => {}).done.then((e) => (ending = e));
      const settle = async (): Promise<void> => {
        for (let i = 0; i < 2000 && !ending; i++) {
          await new Promise((r) => setImmediate(r));
          vi.advanceTimersByTime(1);
        }
      };
      vi.advanceTimersByTime(29 * 60_000);
      await settle();
      expect(ending).toBeUndefined();
      vi.advanceTimersByTime(60_000);
      while (!ending) await settle();
      expect(ending).toEqual({ end: "failed", message: "codex was stopped after 30 minutes." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the program when it is not installed", async () => {
    const job = run({ cmd: "loupe-no-such-agent", args: [] }, temp(), () => {});
    expect(await job.done).toEqual({ end: "failed", message: expect.stringMatching(/could not find the program "loupe-no-such-agent"/) });
  });

  it("ends when the agent does, even if it left something running", async () => {
    agents = useFakeAgents("sleep 5 & exit 0");
    const started = Date.now();
    expect(await run(agentCommand("Claude Code", "x"), temp(), () => {}).done).toEqual({ end: "finished" });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("augmentedPath", () => {
  it("keeps the user's own order first and adds the usual places once", () => {
    const path = augmentedPath({ PATH: "/opt/homebrew/bin:/usr/bin", HOME: "/Users/x" }).split(":");
    expect(path.slice(0, 2)).toEqual(["/opt/homebrew/bin", "/usr/bin"]);
    expect(path).toContain("/Users/x/.local/bin");
    expect(path.filter((d) => d === "/opt/homebrew/bin")).toHaveLength(1);
  });
});

describe("changedFiles: only what changed while the agent ran", () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  function repo(): string {
    const dir = temp();
    git(dir, "init", "-q");
    for (const f of ["a.css", "b.css", "c.css"]) writeFileSync(join(dir, f), "1");
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "start");
    return dir;
  }

  it("lists edited, new and deleted files, and leaves out edits made before", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.css"), "my own edit");
    writeFileSync(join(dir, "mine.txt"), "my own new file");
    const before = await snapshotFolder(dir);
    writeFileSync(join(dir, "b.css"), "agent");
    mkdirSync(join(dir, "new dir"));
    writeFileSync(join(dir, "new dir", "made it.tsx"), "agent");
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "x"), "ignored");
    rmSync(join(dir, "c.css"));
    expect(await changedFiles(dir, before)).toEqual(["b.css", "c.css", "new dir/made it.tsx"]);
  });

  it("notices a second edit to a file that was already changed", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.css"), "my own edit");
    const before = await snapshotFolder(dir);
    expect(await changedFiles(dir, before)).toEqual([]);
    writeFileSync(join(dir, "a.css"), "agent on top");
    expect(await changedFiles(dir, before)).toEqual(["a.css"]);
  });

  it("includes files the agent committed", async () => {
    const dir = repo();
    const before = await snapshotFolder(dir);
    writeFileSync(join(dir, "b.css"), "agent");
    git(dir, "commit", "-qam", "agent commit");
    expect(await changedFiles(dir, before)).toEqual(["b.css"]);
  });

  it("includes the agent's own first commit, and not what it only committed", async () => {
    const dir = temp();
    git(dir, "init", "-q");
    writeFileSync(join(dir, "mine.txt"), "written before");
    const before = await snapshotFolder(dir);
    writeFileSync(join(dir, "made it.tsx"), "agent");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "first");
    expect(await changedFiles(dir, before)).toEqual(["made it.tsx"]);
  });

  it("works before the first commit, and is null outside git", async () => {
    const fresh = temp();
    git(fresh, "init", "-q");
    const before = await snapshotFolder(fresh);
    writeFileSync(join(fresh, "x"), "1");
    expect(await changedFiles(fresh, before)).toEqual(["x"]);
    expect(await snapshotFolder(temp())).toBeNull();
    expect(await changedFiles(temp(), null)).toBeNull();
  });
});
