import type { IncomingMessage } from "node:http";

const LOCAL_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

// A website can point its own name at this computer. Its name is then in the Host header.
export function askedLocally(req: IncomingMessage): boolean {
  const host = `http://${req.headers.host ?? ""}`;
  return URL.canParse(host) && LOCAL_NAMES.has(new URL(host).hostname);
}
