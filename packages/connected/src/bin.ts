import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { installExtension } from "./extension-install";
import { createSelectionStore } from "./selection-store";

const BRIDGE_PORT = 8791;
const HELP = `loupe finds accessibility and design problems on web pages, for you and your coding agent.

  npx loupe-cli extension [--dir <folder>]   Write the Chrome extension to ./loupe-extension
  npx loupe-cli serve [--token]              Connect the extension and your agents on this computer
  npx loupe-cli install-browser              Get the browser loupe opens pages in
  npx loupe-cli mcp                          Talk to one agent over standard input and output

While "serve" runs, add loupe to your agent once:
  claude mcp add --transport http loupe http://127.0.0.1:8792/mcp
  codex mcp add loupe --url http://127.0.0.1:8792/mcp

More: https://github.com/gabrielvuksani/loupe
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// The heavier parts are loaded only by the commands that use them.
async function mcp(): Promise<void> {
  const { runMcp } = await import("./mcp-server");
  endOnSignal(async () => {});
  await runMcp();
}

// The first Ctrl+C lets `finish` end things properly. The next one does not wait for it.
// The browsers loupe opened end with the process.
function endOnSignal(finish: () => Promise<void>): void {
  let first = 0;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
    process.on(signal, () => {
      if (!first) {
        first = Date.now();
        void finish().finally(() => process.exit(0));
        // npm passes on the same key press, so with npx one Ctrl+C arrives twice.
      } else if (Date.now() - first > 250) process.exit(130);
    });
  }
}

async function serve(): Promise<void> {
  const { startBridge } = await import("./ws-bridge");
  const { startHttpMcp, DEFAULT_HTTP_PORT } = await import("./http-mcp");
  const token = process.argv.includes("--token") ? randomUUID() : undefined;
  const store = createSelectionStore();
  const bridge = startBridge(BRIDGE_PORT, store, token);
  const http = startHttpMcp(DEFAULT_HTTP_PORT, store);
  for (const server of [bridge, http]) {
    server.on("error", (e: NodeJS.ErrnoException) =>
      fail(e.code === "EADDRINUSE" ? `Port ${(e as { port?: number }).port} is in use. Is loupe already running?` : `loupe could not start: ${e.message}`),
    );
  }
  bridge.on("listening", () => {
    console.error("loupe is running. Open the loupe panel in Chrome and choose Connected.");
    if (token) console.error(`Token to paste into the panel: ${token}`);
  });
  http.on("listening", () => console.error(`Agents connect to http://127.0.0.1:${DEFAULT_HTTP_PORT}/mcp`));

  // Agents run in their own process group, so they would outlive loupe. This ends them on every way
  // out that runs code, also after an error in the code. Nothing runs when loupe is ended by force, or
  // when Node itself breaks off, such as when it is out of memory.
  process.on("exit", bridge.jobs.killAll);
  endOnSignal(bridge.jobs.stopAll);
}

function extension(): void {
  const i = process.argv.indexOf("--dir");
  const result = installExtension((i > -1 && process.argv[i + 1]) || "loupe-extension");
  if (!result.ok) fail(result.message);
  console.log(`The extension is in ${result.dir}

To load it in Chrome:
  1. Open chrome://extensions
  2. Turn on Developer mode (top right)
  3. Click "Load unpacked" and pick that folder
  4. Click the loupe icon in the toolbar

If loupe was already loaded from this folder, click its reload button instead.`);
}

// Playwright only runs the exact browser build it was made with, so use the copy loupe came with.
function installBrowser(): void {
  const cli = join(dirname(createRequire(import.meta.url).resolve("playwright/package.json")), "cli.js");
  process.exit(spawnSync(process.execPath, [cli, "install", "chromium"], { stdio: "inherit" }).status ?? 1);
}

const command = process.argv[2]?.replace(/^--/, "");
if (command === "mcp" || (command === undefined && !process.stdin.isTTY)) await mcp();
else if (command === "serve") await serve();
else if (command === "extension") extension();
else if (command === "install-browser") installBrowser();
else if (command === undefined || command === "help" || command === "-h") console.log(HELP);
else fail(`loupe has no command "${process.argv[2]}".\n\n${HELP}`);
