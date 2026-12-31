import { sep } from "node:path";
import { agentCommand, run, type AgentName, type Ending, type Run } from "./agents";
import { changedFiles, snapshotFolder } from "./changed-files";

const MAX_OUTPUT_CHARS = 100_000;

export interface RunningJob {
  agent: AgentName;
  folder: string;
}

export type JobEvent = RunningJob &
  ({ phase: "started" } | { phase: "output"; chunk: string } | ({ phase: "ended"; files: string[] | null } & Ending));

interface Job extends RunningJob {
  stopped: boolean;
  run?: Run;
  over?: Promise<void>;
}

export type Jobs = ReturnType<typeof createJobs>;

// One agent at a time per project folder. Two agents in the same files undo each other's work,
// and a folder inside another counts as the same files.
export function createJobs(tell: (event: JobEvent) => void) {
  const jobs = new Map<string, Job>();
  const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(b + sep) || b.startsWith(a + sep);

  // Null when it started, otherwise why it did not.
  function start(agent: AgentName, folder: string, prompt: string): string | null {
    const busy = [...jobs.values()].find((j) => overlaps(j.folder, folder));
    if (busy) return `${busy.agent} is already working in ${busy.folder}. Wait for it to finish, or stop it first.`;
    const job: Job = { agent, folder, stopped: false };
    jobs.set(folder, job);
    tell({ agent, folder, phase: "started" });
    job.over = work(job, prompt)
      .catch((e: unknown) => ({ end: "failed" as const, message: `loupe had a problem of its own: ${e instanceof Error ? e.message : String(e)}`, files: null }))
      .then((ending) => {
        jobs.delete(folder);
        tell({ agent, folder, phase: "ended", ...ending });
      });
    return null;
  }

  async function work(job: Job, prompt: string): Promise<Ending & { files: string[] | null }> {
    const { agent, folder } = job;
    const before = await snapshotFolder(folder);
    let ending: Ending = { end: "stopped" };
    if (!job.stopped) {
      const command = agentCommand(agent, prompt);
      try {
        job.run = run(command, folder, limited((chunk) => tell({ agent, folder, phase: "output", chunk })));
      } catch (e) {
        return { end: "failed", message: `${command.cmd} could not be started: ${e instanceof Error ? e.message : String(e)}`, files: [] };
      }
      ending = await job.run.done;
    }
    return { ...ending, files: await changedFiles(folder, before) };
  }

  function stop(folder: string): Promise<void> {
    const job = jobs.get(folder);
    if (!job) return Promise.resolve();
    job.stopped = true;
    job.run?.stop();
    return job.over!;
  }

  return {
    start,
    stop,
    stopAll: async (): Promise<void> => void (await Promise.all([...jobs.keys()].map(stop))),
    // For when loupe itself is ending and cannot wait.
    killAll: (): void => [...jobs.values()].forEach((job) => job.run?.kill()),
    running: (): RunningJob[] => [...jobs.values()].map(({ agent, folder }) => ({ agent, folder })),
  };
}

function limited(send: (chunk: string) => void): (chunk: string) => void {
  let left = MAX_OUTPUT_CHARS;
  return (chunk) => {
    if (left <= 0) return;
    send(chunk.slice(0, left));
    left -= chunk.length;
    if (left <= 0) send("\n(More output is not shown.)\n");
  };
}
