import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServe, type Cli } from "./helpers/cli";
import { packet, Panel } from "./helpers/daemon";
import { useFakeAgents, type FakeAgents } from "./helpers/fake-agents";
import { serve, type Site } from "./helpers/serve";

// The real CLI, with a stand-in agent that ignores the first signal and keeps editing a file.
let cli: Cli;
let agents: FakeAgents;
let site: Site | undefined;
let folder = "";

async function startWithAgent(): Promise<Panel> {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "loupe-exit-")));
  agents = useFakeAgents(`trap '' TERM INT HUP; echo $$ > "${folder}/pid"; while true; do echo edit >> "${folder}/work"; sleep 0.1; done`);
  cli = await startServe();
  const panel = (await Panel.open(cli.bridgePort))!;
  expect(await panel.ask({ id: 1, type: "send", agent: "Claude Code", folder, packet })).not.toHaveProperty("error");
  await expect.poll(() => existsSync(join(folder, "work")), { timeout: 10_000 }).toBe(true);
  return panel;
}
afterEach(async () => {
  cli?.process.kill("SIGKILL");
  const pid = existsSync(join(folder, "pid")) ? Number(readFileSync(join(folder, "pid"), "utf8")) : 0;
  if (pid && alive(pid)) process.kill(-pid, "SIGKILL");
  cli?.remove();
  agents?.restore();
  await site?.close();
  site = undefined;
});

function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
const agentIsGone = async (): Promise<void> => {
  const pid = Number(readFileSync(join(folder, "pid"), "utf8"));
  await expect.poll(() => alive(pid), { timeout: 1500 }).toBe(false);
  const size = readFileSync(join(folder, "work")).length;
  await new Promise((r) => setTimeout(r, 400));
  expect(readFileSync(join(folder, "work"))).toHaveLength(size);
};
const childrenOf = (pid: number): number[] =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter(([, parent]) => parent === pid).map(([child]) => child!);

describe("when loupe ends, every agent ends", () => {
  it("Ctrl+C once gives an agent 3 seconds, then ends it", async () => {
    await startWithAgent();
    const pressed = Date.now();
    cli.process.kill("SIGINT");
    // npm sends the same key press on, so it can arrive twice. Waiting here in one go, because a
    // timer on a busy computer could come so late that it counts as a second press.
    while (Date.now() - pressed < 20);
    cli.process.kill("SIGINT");
    expect(await cli.ended(pressed)).toBeGreaterThan(2500);
    await agentIsGone();
  });

  it("Ctrl+\\ does the same", async () => {
    await startWithAgent();
    const pressed = Date.now();
    cli.process.kill("SIGQUIT");
    expect(await cli.ended(pressed)).toBeGreaterThan(2500);
    await agentIsGone();
  });

  it("Ctrl+C twice ends everything at once", async () => {
    await startWithAgent();
    cli.process.kill("SIGINT");
    await new Promise((r) => setTimeout(r, 400));
    const again = Date.now();
    cli.process.kill("SIGINT");
    expect(await cli.ended(again)).toBeLessThan(1500);
    await agentIsGone();
  });

  it("Ctrl+C while a page is being checked ends the agent and the browser too", async () => {
    // The page never finishes loading, so the check is still going.
    site = await serve((_req, res) => void res.writeHead(200, { "content-type": "text/html" }).write("<!doctype html><p>slow"));
    const panel = await startWithAgent();
    const before = childrenOf(cli.process.pid!);
    panel.socket.send(JSON.stringify({ id: 2, type: "responsive", url: site.url }));
    let browser: number[] = [];
    await expect.poll(() => (browser = childrenOf(cli.process.pid!).filter((pid) => !before.includes(pid))).length, { timeout: 30_000 }).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 1500));
    const pressed = Date.now();
    cli.process.kill("SIGINT");
    // The open browser does not cut the agent's 3 seconds short.
    expect(await cli.ended(pressed)).toBeGreaterThan(2500);
    await agentIsGone();
    await expect.poll(() => browser.filter(alive), { timeout: 3000 }).toEqual([]);
  });
});
