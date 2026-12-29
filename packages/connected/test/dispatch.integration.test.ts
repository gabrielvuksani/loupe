import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pagePrompt } from "@loupe/engine";
import { agentCommand, isAgent, run } from "../src/agents";
import { reverifyAfterFix } from "../src/render";
import { serve, type Site } from "./helpers/serve";

// A real coding agent fixes a real page. It costs money, so it only runs when asked for:
//   LOUPE_LIVE_DISPATCH=1 LOUPE_AGENT="Claude Code" pnpm test:integration dispatch
const agent = process.env["LOUPE_AGENT"] ?? "Codex";

describe.runIf(process.env["LOUPE_LIVE_DISPATCH"] === "1")("a real agent fixes the contrast failure", () => {
  // The agent works on a copy, so the fixture stays as it is.
  const app = mkdtempSync(join(tmpdir(), "loupe-dispatch-"));
  let site: Site;
  beforeAll(async () => {
    cpSync(fileURLToPath(new URL("./fixtures/dispatch-app", import.meta.url)), app, { recursive: true });
    site = await serve((req, res) => {
      const css = req.url === "/styles.css";
      res.writeHead(200, { "content-type": css ? "text/css" : "text/html" }).end(readFileSync(join(app, css ? "styles.css" : "index.html")));
    });
  });
  afterAll(() => site?.close());

  it("and the same check then passes", async () => {
    if (!isAgent(agent)) throw new Error(`LOUPE_AGENT must be an agent loupe knows, not ${agent}`);
    const { before } = await reverifyAfterFix(site.url, []);
    expect(before.findings.map((f) => f.ruleId)).toContain("contrast");
    const failures = before.findings.filter((f) => f.category === "a11y");
    expect(await run(agentCommand(agent, pagePrompt(failures)), app, () => {}).done).toEqual({ end: "finished" });
    const { after } = await reverifyAfterFix(site.url, []);
    expect(after.findings.map((f) => f.ruleId)).not.toContain("contrast");
  }, 600_000);
});
