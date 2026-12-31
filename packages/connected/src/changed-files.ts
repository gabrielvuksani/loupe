import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { augmentedPath } from "./agents";

const BIG_FILE = 10_000_000;

// Where a git project stands: its commit, and a fingerprint of every file that differs from it.
export interface FolderSnapshot {
  root: string;
  commit: string;
  files: Map<string, string>;
}

// Reads only. It never touches the project's files, index or history.
async function git(folder: string, ...args: string[]): Promise<string> {
  const env = { ...process.env, PATH: augmentedPath(process.env), GIT_OPTIONAL_LOCKS: "0" };
  return (await promisify(execFile)("git", args, { cwd: folder, env, timeout: 15_000, maxBuffer: 64_000_000 })).stdout;
}

// Null when the folder is not in a git project.
export async function snapshotFolder(folder: string): Promise<FolderSnapshot | null> {
  try {
    const root = (await git(folder, "rev-parse", "--show-toplevel")).trimEnd();
    const commit = await git(folder, "rev-parse", "--verify", "HEAD").catch(() => "");
    const status = await git(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all");
    const paths = status.split("\0").filter(Boolean).map((entry) => entry.slice(3));
    return { root, commit: commit.trim(), files: new Map(await Promise.all(paths.map(async (p) => [p, await fingerprint(join(root, p))] as const))) };
  } catch {
    return null;
  }
}

async function fingerprint(path: string): Promise<string> {
  try {
    const { size, mtimeMs } = await stat(path);
    return size > BIG_FILE ? `${size} ${mtimeMs}` : createHash("sha1").update(await readFile(path)).digest("hex");
  } catch {
    return "gone";
  }
}

// The files in commits made since. Before the first commit there is nothing to compare with.
function committedSince(root: string, before: string, after: string): Promise<string> {
  return before ? git(root, "diff", "--name-only", "--no-renames", "-z", before, after) : git(root, "ls-tree", "-r", "--name-only", "-z", after);
}

// Files that changed since the snapshot, new and deleted ones too. Null when it cannot be known.
export async function changedFiles(folder: string, before: FolderSnapshot | null): Promise<string[] | null> {
  const after = before && (await snapshotFolder(folder));
  if (!before || !after) return null;
  const committed = before.commit === after.commit ? "" : await committedSince(after.root, before.commit, after.commit).catch(() => "");
  const possible = new Set([...before.files.keys(), ...after.files.keys(), ...committed.split("\0").filter(Boolean)]);
  const changed = await Promise.all(
    [...possible].map(async (p) => {
      const old = before.files.get(p);
      // A file that differed from the commit before may only have been committed since.
      return old === undefined || old !== (after.files.get(p) ?? (await fingerprint(join(after.root, p)))) ? p : null;
    }),
  );
  return changed.filter((p) => p !== null).sort();
}
