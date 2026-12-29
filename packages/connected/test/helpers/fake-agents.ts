import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeAgents {
  // One entry per start: which agent, in which folder.
  starts(): Array<{ agent: string; cwd: string }>;
  // The last prompt an agent was given.
  prompt(): string;
  restore(): void;
}

// Stand-ins for every agent loupe can start, first on PATH, so a test can never start a real one.
// `script` is shell code to run as the agent's work.
export function useFakeAgents(script = "echo working"): FakeAgents {
  const dir = mkdtempSync(join(tmpdir(), "loupe-agents-"));
  const log = join(dir, "starts.log");
  const prompt = join(dir, "prompt.txt");
  for (const name of ["claude", "codex", "opencode"]) {
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\necho "${name} $(pwd)" >> "${log}"\nprintf '%s\\n' "$@" > "${prompt}"\n${script}\n`);
    chmodSync(file, 0o755);
  }
  const before = process.env["PATH"];
  process.env["PATH"] = `${dir}:${before}`;
  return {
    starts: () =>
      existsSync(log)
        ? readFileSync(log, "utf8").trim().split("\n").map((l) => ({ agent: l.split(" ")[0]!, cwd: l.slice(l.indexOf(" ") + 1) }))
        : [],
    prompt: () => readFileSync(prompt, "utf8"),
    restore: () => void (process.env["PATH"] = before),
  };
}
