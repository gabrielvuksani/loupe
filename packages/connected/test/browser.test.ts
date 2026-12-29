import { expect, it } from "vitest";
import { arrivalNotices, launchProblem } from "../src/browser";

it("turns the browser's own start errors into something a person can act on", () => {
  expect(launchProblem("browserType.launch: Executable doesn't exist at /x/chromium")).toMatch(/npx loupe-cli install-browser/);
  expect(launchProblem("launch failed\n[err] No usable sandbox! If you are running on Ubuntu 23.10+")).toMatch(/LOUPE_NO_SANDBOX=1/);
  expect(launchProblem("Out of memory\nargs: --no-sandbox")).toBe("The browser did not start. Out of memory");

  // All of what Playwright writes, on a computer without the browser and on Linux without the libraries.
  const boxed = (...lines: string[]): string => {
    const width = Math.max(...lines.map((l) => l.length));
    const box = ["\u2554" + "\u2550".repeat(width + 2) + "\u2557", ...lines.map((l) => `\u2551 ${l.padEnd(width)} \u2551`), "\u255a" + "\u2550".repeat(width + 2) + "\u255d"];
    return `Error: browserType.launch: \n${box.join("\n")}`;
  };
  const missing = boxed("Host system is missing dependencies to run browsers.", "Please install them with the following command:", "", "    sudo npx playwright install-deps", "", "Alternatively, use apt:", "    sudo apt-get install libnss3\\", "        libatk1.0-0", "", "<3 Playwright Team");
  expect(launchProblem(missing)).toBe("This computer is missing system libraries the browser needs. Run: npx playwright install-deps chromium");
  const absent = `Error: browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/chromium-1260/chrome-linux/chrome\n${boxed("Looks like Playwright was just installed or updated.", "Please run the following command to download new browsers:", "", "    npx playwright install", "", "<3 Playwright Team").split("\n").slice(1).join("\n")}`;
  expect(launchProblem(absent)).toBe("loupe's browser is not installed yet. Run: npx loupe-cli install-browser");
  expect(launchProblem("chrome: error while loading shared libraries: libnss3.so")).toMatch(/install-deps/);
  expect(launchProblem("Error: browserType.launch: \n\u2554\u2550\u2557\n\u2551 Something else went wrong \u2551\n")).toBe("The browser did not start. Something else went wrong");
});

it("says when it is not the page that was asked for", () => {
  const url = "http://localhost:3000/account";
  expect(arrivalNotices(url, `${url}#top`, 200)).toEqual([]);
  expect(arrivalNotices("http://localhost:3000", "http://localhost:3000/", 200)).toEqual([]);
  // An app that keeps its routes after the #.
  expect(arrivalNotices("http://localhost:3000/#/account", "http://localhost:3000/#/login", 200)).toEqual([expect.stringMatching(/#\/account led to .*#\/login/)]);
  expect(arrivalNotices("http://localhost:3000", "http://localhost:3000/#/", 200)).toEqual([]);
  expect(arrivalNotices("http://localhost:3000/#/account", "http://localhost:3000/#/account", 200)).toEqual([]);
  expect(arrivalNotices(url, url, 404)).toEqual([expect.stringMatching(/error 404/)]);
  expect(arrivalNotices(url, "http://localhost:3000/login", 200)).toEqual([expect.stringMatching(/account led to .*\/login/)]);
  expect(arrivalNotices(url, "http://localhost:3000/login", 500)).toHaveLength(2);
});
