import { afterEach, describe, expect, it } from "vitest";
import * as http from "node:http";
import * as net from "node:net";
import { assertWebUrl, isBlockedAddress, startAddressGuard, type AddressGuard, type Resolve } from "../src/address-guard";
import { serve, type Site } from "./helpers/serve";

describe("isBlockedAddress", () => {
  it.each([
    "169.254.169.254",
    "169.254.0.1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "0:0:0:0:0:ffff:a9fe:a9fe",
    "::a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "2002:a9fe:a9fe::1",
    "fe80::1",
    "febf::1",
    "fe80::1%en0",
    "fd00:ec2::254",
    "fd00:0ec2:0:0:0:0:0:254",
    "fd20:ce::254",
    "100.100.100.200",
    "::ffff:100.100.100.200",
    "fd00:ec2::23",
    "192.0.0.192",
    "::ffff:192.0.0.192",
    "168.63.129.16",
    // The same IPv4 addresses, written in the ways a network can translate them to IPv6.
    ...["6464:64c8", "c000:c0", "a83f:8110", "a9fe:a9fe"].flatMap((v4) => [`::${v4}`, `64:ff9b::${v4}`, `::ffff:0:${v4}`, `2002:${v4}::1`]),
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.10", "100.64.0.1", "fd12:3456::1", "8.8.8.8", "2606:4700::1111", "64:ff9b::7f00:1", "::ffff:0:a00:5", "2002:a00:5::1", "64:ff9b::6464:64c9"])(
    "allows %s",
    (ip) => expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe("assertWebUrl", () => {
  it("allows http and https only", () => {
    expect(() => assertWebUrl("http://localhost:3000/")).not.toThrow();
    expect(() => assertWebUrl("file:///etc/passwd")).toThrow(/http/);
    expect(() => assertWebUrl("not a url")).toThrow(/not a web address/);
  });
});

describe("the guard checks the address it is about to connect to", () => {
  const open: Array<{ close(): unknown }> = [];
  afterEach(async () => {
    for (const x of open.splice(0)) await x.close();
  });
  async function setup(resolve?: Resolve): Promise<{ site: Site; guard: AddressGuard }> {
    const site = await serve({ "/": "hello from the site" });
    const guard = await startAddressGuard(resolve);
    open.push(site, guard);
    return { site, guard };
  }
  // Ask for a page the way a browser asks a proxy.
  const get = (guard: AddressGuard, url: string): Promise<string> =>
    new Promise((done) => {
      const { hostname, port } = new URL(guard.url);
      const req = http.get({ host: hostname, port, path: url, headers: { host: new URL(url).host } }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d)).on("end", () => done(`${res.statusCode} ${body}`));
      });
      req.on("error", () => done("refused"));
    });
  const tunnel = (guard: AddressGuard, target: string): Promise<string> =>
    new Promise((done) => {
      const { hostname, port } = new URL(guard.url);
      const socket = net.connect(Number(port), hostname, () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      socket.once("data", (d) => (done(String(d).split("\r\n")[0]!), socket.destroy())).on("error", () => done("refused")).on("close", () => done("refused"));
    });

  it("lets a local dev server through, by address and by name", async () => {
    const { site, guard } = await setup();
    expect(await get(guard, `${site.url}/`)).toBe("200 hello from the site");
    expect(await tunnel(guard, new URL(site.url).host)).toMatch(/200/);
    expect(guard.refused).toEqual([]);
  });

  it.each(["169.254.169.254", "[::ffff:a9fe:a9fe]", "[fd00:ec2::254]", "100.100.100.200", "metadata.google.internal", "metadata.google.internal.", "metadata.goog"])(
    "refuses %s for http and for https",
    async (host) => {
      const { guard } = await setup(async () => ["93.184.216.34"]);
      expect(await get(guard, `http://${host}/latest/meta-data/`)).toBe("refused");
      expect(await tunnel(guard, `${host}:443`)).toBe("refused");
      expect(guard.refused).toHaveLength(2);
    },
  );

  it("refuses a name when any of its addresses is blocked", async () => {
    const { guard } = await setup(async () => ["93.184.216.34", "169.254.169.254"]);
    expect(await get(guard, "http://mixed.test/")).toBe("refused");
  });

  it("checks every connection, so a second DNS answer cannot get past it", async () => {
    let lookups = 0;
    const { site, guard } = await setup(async () => (lookups++ === 0 ? ["127.0.0.1"] : ["169.254.169.254"]));
    const url = `http://rebind.test:${new URL(site.url).port}/`;
    expect(await get(guard, url)).toBe("200 hello from the site");
    expect(await get(guard, url)).toBe("refused");
    expect(guard.refused).toEqual([`rebind.test:${new URL(site.url).port}`]);
  });

  it.each(["HTTP/1.1 099 Odd", "HTTP/1.1 000 Odd", "HTTP/1.1 200 O\u0001dd", "not http at all"])("survives a server that answers %j", async (status) => {
    const { guard } = await setup();
    const odd = net.createServer((socket) => void socket.on("error", () => {}).once("data", () => socket.end(`${status}\r\nX-Odd: a\r\n\r\nbody`)));
    await new Promise<void>((r) => odd.listen(0, "127.0.0.1", r));
    open.push({ close: () => new Promise((r) => odd.close(r)) });
    await get(guard, `http://127.0.0.1:${(odd.address() as net.AddressInfo).port}/`);
    // Still there, and still doing its job.
    expect(await get(guard, "http://169.254.169.254/")).toBe("refused");
  });

  it("a name that does not exist is an ordinary failure, not a refusal", async () => {
    const { guard } = await setup(async () => {
      throw new Error("ENOTFOUND");
    });
    expect(await get(guard, "http://nope.test/")).toBe("refused");
    expect(guard.refused).toEqual([]);
  });
});
