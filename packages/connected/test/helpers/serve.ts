import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Site {
  url: string;
  close(): Promise<void>;
}

// A local website for one test file. A page is HTML by path, or a handler.
export async function serve(
  pages: Record<string, string> | ((req: IncomingMessage, res: ServerResponse) => void),
): Promise<Site> {
  const server: Server = createServer((req, res) => {
    if (typeof pages === "function") return pages(req, res);
    const html = pages[(req.url ?? "/").split("?")[0]!];
    res.writeHead(html === undefined ? 404 : 200, { "content-type": "text/html" });
    res.end(html ?? "");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((r) => void server.close(() => r()));
    },
  };
}

export const page = (body: string, css = "", title = "fixture"): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body><main><h1>Fixture</h1>${body}</main></body></html>`;
