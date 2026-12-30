import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXTENSION_KEY } from "@loupe/engine";
import { installExtension } from "../src/extension-install";
import { tempFolder } from "./helpers/temp";

const temp = (): string => tempFolder("ext");

function builtExtension(): string {
  const dir = temp();
  mkdirSync(join(dir, "icon"));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ name: "Loupe", version: "2", key: EXTENSION_KEY }));
  writeFileSync(join(dir, "icon", "16.png"), "x");
  return dir;
}

describe("installExtension", () => {
  it("writes every file to a new folder, and to an empty one", () => {
    for (const dest of [join(temp(), "loupe-extension"), temp()]) {
      expect(installExtension(dest, builtExtension())).toMatchObject({ ok: true, dir: dest });
      expect(existsSync(join(dest, "manifest.json"))).toBe(true);
      expect(existsSync(join(dest, "icon", "16.png"))).toBe(true);
    }
  });

  it("refuses a folder that holds something else, and leaves it exactly as it was", () => {
    const manifest = '{"name":"Somebody else\'s extension"}';
    for (const [file, text] of [["manifest.json", manifest], ["manifest.json", "not json"], ["notes.txt", "mine"]] as const) {
      const dest = temp();
      writeFileSync(join(dest, file), text);
      const result = installExtension(dest, builtExtension());
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/not empty/);
      expect(readdirSync(dest)).toEqual([file]);
      expect(readFileSync(join(dest, file), "utf8")).toBe(text);
    }
  });

  it("updates a folder that already holds loupe, with or without the newer fixed key", () => {
    for (const old of [{ name: "Loupe", version: "1", key: EXTENSION_KEY }, { name: "Loupe", version: "1", side_panel: { default_path: "sidepanel.html" } }]) {
      const dest = temp();
      writeFileSync(join(dest, "manifest.json"), JSON.stringify(old));
      expect(installExtension(dest, builtExtension()).ok).toBe(true);
      expect(JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8")).version).toBe("2");
    }
  });

  it("leaves no old files behind when it updates, and keeps what someone added", () => {
    const [dest, old, next] = [temp(), builtExtension(), builtExtension()];
    writeFileSync(join(old, "icon", "old-1a2b.png"), "x");
    installExtension(dest, old);
    writeFileSync(join(dest, "my notes.txt"), "mine");
    expect(installExtension(dest, next).ok).toBe(true);
    expect(readdirSync(join(dest, "icon"))).toEqual(["16.png"]);
    expect(readdirSync(dest).sort()).toEqual(["icon", "manifest.json", "my notes.txt"]);
  });

  it("refuses a path that is a file", () => {
    const file = join(temp(), "file");
    writeFileSync(file, "mine");
    expect(installExtension(file, builtExtension()).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("mine");
  });

  it("says how to build the extension when it is missing", () => {
    const result = installExtension(join(temp(), "x"), join(tmpdir(), "nope-missing-9d3f1a"));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/build/i);
  });
});
