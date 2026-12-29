import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests run fast; the real-browser integration test is opt-in
    // via `pnpm test:integration`.
    // Some of these start real processes, which takes a while on a busy machine.
    testTimeout: 15_000,
    exclude: ["**/node_modules/**", "**/dist/**", "**/*integration.test.ts"],
  },
});
