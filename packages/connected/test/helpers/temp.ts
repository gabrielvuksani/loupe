import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const made: string[] = [];

// A new folder for the tests of one file. It goes away when they are done, after everything else has ended.
export function tempFolder(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `loupe-${name}-`)));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
