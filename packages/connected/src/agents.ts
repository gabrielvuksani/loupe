import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const TIME_LIMIT_MS = 30 * 60_000;

// How each agent is started: no terminal, and allowed to edit files in the folder.
const AGENTS = {
  "Claude Code": (prompt: string) => ({ cmd: "claude", args: ["-p", prompt, "--permission-mode", "acceptEdits"] }),
  Codex: (prompt: string) => ({ cmd: "codex", args: ["exec", "--sandbox", "workspace-write", prompt] }),
  OpenCode: (prompt: string) => ({ cmd: "opencode", args: ["run", prompt] }),
};
export type AgentName = keyof typeof AGENTS;

export function isAgent(name: unknown): name is AgentName {
  return typeof name === "string" && Object.hasOwn(AGENTS, name);
}

export interface Command {
  cmd: string;
  args: string[];
}

export function agentCommand(agent: AgentName, prompt: string): Command {
  return AGENTS[agent](prompt);
}

// The real folder behind what someone typed, or what is wrong with it.
export function projectFolder(typed: string): { folder: string } | { problem: string } {
  const path = typed.trim().replace(/^~(?=$|\/)/, homedir());
  if (!path) return { problem: "Enter the project folder that holds this site's code." };
  if (!isAbsolute(path)) return { problem: `Enter the full path of the project folder, like ${join(homedir(), "code", "my-app")}.` };
  const stats = statSync(path, { throwIfNoEntry: false });
  if (!stats) return { problem: `There is no folder at ${path}.` };
  if (!stats.isDirectory()) return { problem: `${path} is a file. Enter the folder it is in.` };
  return { folder: realpathSync.native(path) };
}

export type Ending = { end: "finished" } | { end: "stopped" } | { end: "failed"; message: string };

export interface Run {
  done: Promise<Ending>;
  stop(): void;
  // At once, with no time to finish.
  kill(): void;
}

export function run({ cmd, args }: Command, folder: string, onOutput: (chunk: string) => void): Run {
  const env = { ...process.env, PATH: augmentedPath(process.env) };
  // Its own process group, so stopping it also stops whatever it started.
  const group = process.platform !== "win32";
  const child = spawn(cmd, args, { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"], detached: group });
  let asked: Ending | null = null;
  let force: NodeJS.Timeout | undefined;

  const kill = (signal: NodeJS.Signals): void => {
    try {
      if (group && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // It has already ended.
    }
  };
  const end = (why: Ending): void => {
    if (asked) return;
    asked = why;
    kill("SIGTERM");
    force = setTimeout(() => kill("SIGKILL"), 3000).unref();
  };
  const timer = setTimeout(() => end({ end: "failed", message: `${cmd} was stopped after ${TIME_LIMIT_MS / 60_000} minutes.` }), TIME_LIMIT_MS);

  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", onOutput);
  const done = new Promise<Ending>((resolve) => {
    child.on("error", (e: NodeJS.ErrnoException) =>
      resolve({
        end: "failed",
        message:
          e.code === "ENOENT"
            ? `loupe could not find the program "${cmd}". Install it, or start loupe from a terminal where "${cmd}" works.`
            : `${cmd} did not start: ${e.message}`,
      }),
    );
    child.on("exit", (code) => {
      // Stopped means all of it, now: loupe itself may be about to end too.
      if (asked) kill("SIGKILL");
      clearTimeout(force);
      // Something a finished agent left running can hold its output open, so do not wait for that.
      setTimeout(() => resolve(asked ?? (code === 0 ? { end: "finished" } : { end: "failed", message: `${cmd} ended with an error (code ${code ?? "none"}).` })), 100);
    });
  });
  void done.then(() => clearTimeout(timer));
  return { done, stop: () => end({ end: "stopped" }), kill: () => kill("SIGKILL") };
}

// A daemon started from a desktop app or npx often lacks the folders where agents are installed.
// The user's own entries stay first.
export function augmentedPath(env: NodeJS.ProcessEnv): string {
  const sep = process.platform === "win32" ? ";" : ":";
  const home = env["HOME"] || env["USERPROFILE"] || "";
  const usual = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    ...(home ? [".local/bin", ".npm-global/bin", ".bun/bin", ".deno/bin", ".volta/bin", ".cargo/bin", ".yarn/bin"].map((d) => `${home}/${d}`) : []),
  ];
  return [...new Set([...(env["PATH"] || env["Path"] || "").split(sep).filter(Boolean), ...usual])].join(sep);
}
