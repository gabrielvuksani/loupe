import { expect, it } from "vitest";
import { arrivalNotices, launchProblem } from "../src/browser";

it("turns the browser's own start errors into something a person can act on", () => {
  expect(launchProblem("browserType.launch: Executable doesn't exist at /x/chromium")).toMatch(/npx loupe-cli install-browser/);
  expect(launchProblem("launch failed\n[err] No usable sandbox! If you are running on Ubuntu 23.10+")).toMatch(/LOUPE_NO_SANDBOX=1/);
  expect(launchProblem("Out of memory\nargs: --no-sandbox")).toBe("The browser did not start. Out of memory");

  // As Playwright writes it on a Linux computer without the libraries: an empty line, then a box.
  const boxed = "Error: browserType.launch: \n\u2554\u2550\u2550\u2550\u2557\n\u2551 Host system is missing dependencies to run browsers. \u2551\n\u255a\u2550\u2550\u2550\u255d";
  expect(launchProblem(boxed)).toMatch(/missing system libraries.*npx playwright install-deps chromium/);
  expect(launchProblem("chrome: error while loading shared libraries: libnss3.so")).toMatch(/install-deps/);
  expect(launchProblem("Error: browserType.launch: \n\u2554\u2550\u2557\n\u2551 Something else went wrong \u2551\n")).toBe("The browser did not start. Something else went wrong");
});

it("says when it is not the page that was asked for", () => {
  const url = "http://localhost:3000/account";
  expect(arrivalNotices(url, `${url}#top`, 200)).toEqual([]);
  expect(arrivalNotices("http://localhost:3000", "http://localhost:3000/", 200)).toEqual([]);
  expect(arrivalNotices(url, url, 404)).toEqual([expect.stringMatching(/error 404/)]);
  expect(arrivalNotices(url, "http://localhost:3000/login", 200)).toEqual([expect.stringMatching(/account led to .*\/login/)]);
  expect(arrivalNotices(url, "http://localhost:3000/login", 500)).toHaveLength(2);
});
