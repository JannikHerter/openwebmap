import { Resolver } from "node:dns/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { Motis } from "../src/motis.ts";
import { Valhalla } from "../src/valhalla.ts";

it("asks DNS directly for both Compose routers, outside the feed lookup queue", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/api/v6/stoptimes?n=1") res.end('{"stopTimes":[]}');
    else if (req.url === "/status") res.end('{"tileset_last_modified":42}');
    else res.writeHead(404).end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  const dns = vi.spyOn(Resolver.prototype, "resolve4").mockResolvedValue(["127.0.0.1"]);
  try {
    const motis = new Motis(`http://motis:${port}`);
    const valhalla = new Valhalla({
      baseUrl: `http://valhalla:${port}`,
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
    });
    expect(await motis.stopTimes("?n=1")).toEqual({ stopTimes: [] });
    expect(await valhalla.status()).toEqual({ tileset_last_modified: 42 });
    expect(dns.mock.calls).toEqual([["motis"], ["valhalla"]]);
  } finally {
    dns.mockRestore();
    server.close();
  }
});
