import { expect, it } from "vitest";
import { launchProblem } from "../src/browser";

it("turns the browser's own start errors into something a person can act on", () => {
  expect(launchProblem("browserType.launch: Executable doesn't exist at /x/chromium")).toMatch(/npx loupe-cli install-browser/);
  expect(launchProblem("launch failed\n[err] No usable sandbox! If you are running on Ubuntu 23.10+")).toMatch(/LOUPE_NO_SANDBOX=1/);
  expect(launchProblem("Out of memory\nargs: --no-sandbox")).toBe("The browser did not start. Out of memory");
});
