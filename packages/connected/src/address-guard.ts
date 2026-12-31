import * as dns from "node:dns/promises";
import * as http from "node:http";
import * as net from "node:net";

// Addresses no page may reach through loupe: they hand out a cloud machine's credentials.
// localhost and private networks stay open, because that is where dev servers are.
const blocked = new net.BlockList();
blocked.addSubnet("fe80::", 10, "ipv6"); // link-local
blocked.addAddress("fd00:ec2::254", "ipv6"); // AWS
blocked.addAddress("fd00:ec2::23", "ipv6"); // AWS, for containers
blocked.addAddress("fd20:ce::254", "ipv6"); // Google Cloud
for (const [ip, bits] of [
  ["169.254.0.0", 16], // link-local, home of most metadata services
  ["100.100.100.200", 32], // Alibaba Cloud
  ["192.0.0.192", 32], // Oracle Cloud Classic
  ["168.63.129.16", 32], // Azure
] as const) {
  blocked.addSubnet(ip, bits, "ipv4");
  // The ways to write it inside an IPv6 address. BlockList handles ::ffff: itself.
  const [a, b, c, d] = ip.split(".").map(Number) as [number, number, number, number];
  const v4 = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  for (const prefix of ["::", "64:ff9b::", "::ffff:0:"]) blocked.addSubnet(prefix + v4, 96 + bits, "ipv6");
  blocked.addSubnet(`2002:${v4}::`, 16 + bits, "ipv6");
}
const BLOCKED_NAMES = new Set(["metadata.google.internal", "metadata.goog"]);

export function isBlockedAddress(ip: string): boolean {
  const address = ip.split("%")[0]!;
  const family = net.isIP(address);
  return family !== 0 && blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

export function assertWebUrl(url: string): void {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed) throw new Error(`"${url}" is not a web address.`);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`loupe only opens http and https pages, not ${parsed.protocol}`);
}

export type Resolve = (host: string) => Promise<string[]>;
const systemResolve: Resolve = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export interface AddressGuard {
  url: string;
  // host:port of every connection it refused
  refused: string[];
  close(): Promise<void>;
}

// A small proxy on this computer that the browser must send everything through: pages,
// redirects, frames, scripts, sockets. It looks each name up once, checks the answer, and
// connects to that same address, so there is no second lookup to fool.
export async function startAddressGuard(resolve: Resolve = systemResolve): Promise<AddressGuard> {
  const refused: string[] = [];

  async function connect(host: string, port: number): Promise<net.Socket> {
    const name = host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    const addresses = net.isIP(name) || BLOCKED_NAMES.has(name) ? [name] : await resolve(name);
    if (addresses.some((a) => BLOCKED_NAMES.has(a) || isBlockedAddress(a))) {
      refused.push(`${host}:${port}`);
      throw new Error("blocked address");
    }
    let failure: unknown = new Error("no address");
    for (const address of addresses) {
      const socket = net.connect({ host: address, port });
      try {
        await new Promise<void>((ok, fail) => void socket.once("connect", ok).once("error", fail));
        return socket;
      } catch (e) {
        failure = e;
      }
    }
    throw failure;
  }

  // Dropping the connection makes the browser report a failed load. An error page would be
  // checked as if it were the site.
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "");
      const socket = await connect(url.hostname, Number(url.port) || 80);
      const upstream = http.request({ createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, connection: "close" } }, (reply) => {
        reply.on("error", () => res.destroy());
        try {
          res.writeHead(reply.statusCode ?? 502, reply.statusMessage, reply.headers);
          reply.pipe(res);
        } catch {
          res.destroy(); // a status or header that cannot be passed on
        }
      });
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    })().catch(() => req.destroy());
  });
  server.on("connect", (req, client: net.Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    void (async () => {
      const { hostname, port } = new URL(`http://${req.url}`);
      const socket = await connect(hostname, Number(port) || 80);
      socket.on("error", () => client.destroy());
      client.on("close", () => socket.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.write(head);
      socket.pipe(client).pipe(socket);
    })().catch(() => client.destroy());
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));

  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    refused,
    close: () => {
      server.closeAllConnections();
      return new Promise((done) => void server.close(() => done()));
    },
  };
}
