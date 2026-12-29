import { chromium } from "playwright";
import { expect, test, vi } from "vitest";
import { runLighthouse } from "../src/lighthouse-adapter";

// A missing program would otherwise end the whole daemon, not just this check.
test("says how to get the browser when it is missing", async () => {
  vi.spyOn(chromium, "executablePath").mockReturnValue("/nowhere/chrome");
  await expect(runLighthouse("http://127.0.0.1:9/", "http://127.0.0.1:9")).rejects.toThrow("npx loupe-cli install-browser");
});
