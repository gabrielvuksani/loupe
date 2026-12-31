import { existsSync, readFileSync } from "node:fs";
import { bundledExtensionDir } from "./extension-install";

let script: string | undefined;

// The checks, read from the same built file the extension loads.
export function inPageScript(): string {
  if (script === undefined) {
    const file = `${bundledExtensionDir()}/in-page.js`;
    if (!existsSync(file)) throw new Error(`loupe's checks are missing (${file}). Run "pnpm --filter @loupe/extension build".`);
    script = readFileSync(file, "utf8");
  }
  return script;
}
