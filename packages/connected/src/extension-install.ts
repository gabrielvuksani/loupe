import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_KEY } from "@loupe/engine";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// The built extension: next to the published CLI, or in the workspace when run from source.
export function bundledExtensionDir(): string {
  const shipped = here("./extension");
  return existsSync(shipped) ? shipped : here("../../extension/.output/chrome-mv3");
}

export interface InstallResult {
  ok: boolean;
  dir: string;
  message: string;
}

// Copy the extension into a folder, but never over anything that is not loupe's own.
export function installExtension(targetDir: string, sourceDir: string = bundledExtensionDir()): InstallResult {
  const dir = resolve(targetDir);
  const refuse = (message: string): InstallResult => ({ ok: false, dir, message });
  if (!existsSync(sourceDir)) {
    return refuse(`The extension has not been built (${sourceDir}). Run "pnpm --filter @loupe/extension build".`);
  }
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) return refuse(`${dir} is a file. Pick a folder with --dir.`);
    if (readdirSync(dir).length > 0 && !holdsLoupe(dir)) {
      return refuse(`${dir} is not empty and does not hold loupe's extension. Nothing was changed. Pick another folder with --dir.`);
    }
  }
  // Only what loupe ships is replaced. A file someone added next to it stays, and one inside a folder of
  // loupe's goes with that folder.
  for (const name of readdirSync(sourceDir)) rmSync(join(dir, name), { recursive: true, force: true });
  cpSync(sourceDir, dir, { recursive: true });
  return { ok: true, dir, message: `Extension written to ${dir}` };
}

function holdsLoupe(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    // Copies from before the fixed key are known by their name and side panel.
    return manifest.key === EXTENSION_KEY || (manifest.name === "Loupe" && manifest.side_panel?.default_path === "sidepanel.html");
  } catch {
    return false;
  }
}
