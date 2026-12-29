import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));

export interface Cli {
  process: ChildProcess;
  bridgePort: number;
  // Resolves with how long it took to end after `since`.
  ended(since: number): Promise<number>;
  remove(): void;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return port;
}

// The real built CLI in a process of its own. Only the ports are changed, in a copy, so a test never
// meets a loupe that is running on this computer.
export async function startServe(): Promise<Cli> {
  const dir = mkdtempSync(join(tmpdir(), "loupe-cli-"));
  cpSync(join(PACKAGE, "dist"), join(dir, "dist"), { recursive: true });
  symlinkSync(join(PACKAGE, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  const [bridgePort, mcpPort] = [await freePort(), await freePort()];
  for (const file of readdirSync(join(dir, "dist")).filter((f) => f.endsWith(".js"))) {
    const path = join(dir, "dist", file);
    writeFileSync(path, readFileSync(path, "utf8").replaceAll("8791", String(bridgePort)).replaceAll("8792", String(mcpPort)));
  }
  const child = spawn(process.execPath, [join(dir, "dist", "bin.js"), "serve"], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  await new Promise<void>((ready, fail) => {
    child.stderr!.on("data", (d) => String((said += d)).includes("/mcp") && ready());
    child.once("exit", () => fail(new Error(`loupe did not start: ${said}`)));
  });
  let over = 0;
  const exit = new Promise<void>((r) => child.once("exit", () => ((over = Date.now()), r())));
  return {
    process: child,
    bridgePort,
    ended: async (since) => (await exit, over - since),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
