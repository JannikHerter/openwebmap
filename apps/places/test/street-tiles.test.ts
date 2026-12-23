import { describe, expect, it } from "vitest";
import { region } from "../src/region.ts";
import { inRegion, StreetTiles } from "../src/street-tiles.ts";

describe("street photo tiles", () => {
  it("serves only our region and zooms", async () => {
    // z12 Cologne, the tile at the west edge and the one just outside it
    const west = Math.floor(((region().west + 180) / 360) * 2 ** 12);
    expect(inRegion(12, 2124, 1372)).toBe(true);
    expect(inRegion(12, west, 1372)).toBe(true);
    expect(inRegion(12, west - 1, 1372)).toBe(false);
    let calls = 0;
    const tiles = new StreetTiles("test", (async () => {
      calls++;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as unknown as typeof fetch);
    expect((await tiles.get(12, west - 1, 1372)).status).toBe("none");
    expect((await tiles.get(5, 16, 10)).status).toBe("none");
    expect((await tiles.get(12, 2124, 1372)).status).toBe("ok");
    expect((await tiles.get(12, 2124, 1372)).status).toBe("ok");
    expect(calls).toBe(1);
  });
});

describe("street photo tiles upstream", () => {
  it("falls back to OSM-FR's tiles when the federated catalogue fails", async () => {
    const urls: string[] = [];
    const tiles = new StreetTiles("test", (async (url: string) => {
      urls.push(url);
      if (url.startsWith("https://api.panoramax.xyz/")) return new Response("", { status: 502 });
      return new Response(new Uint8Array([7]), { status: 200 });
    }) as unknown as typeof fetch);
    const tile = await tiles.get(13, 4248, 2744);
    expect(tile.status).toBe("ok");
    expect(urls).toEqual([
      "https://api.panoramax.xyz/api/map/13/4248/2744.mvt",
      "https://panoramax.openstreetmap.fr/api/map/13/4248/2744.mvt",
    ]);
  });

  it("goes straight to OSM-FR while the catalogue keeps failing", async () => {
    const urls: string[] = [];
    const tiles = new StreetTiles("test", (async (url: string) => {
      urls.push(url);
      if (url.startsWith("https://api.panoramax.xyz/")) throw new Error("timeout");
      return new Response(new Uint8Array([7]), { status: 200 });
    }) as unknown as typeof fetch);
    for (let x = 4248; x < 4254; x++) expect((await tiles.get(13, x, 2744)).status).toBe("ok");
    // five tries, then the sixth tile skips it
    expect(urls.filter((u) => u.startsWith("https://api.panoramax.xyz/"))).toHaveLength(5);
  });
});
