import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type Coverage,
  IMAGERY_SOURCES,
  type ImagerySource,
  publicInfo,
  resolveSources,
  selectSource,
  sourcesInView,
  tileBbox3857,
  tileCenter,
  upstreamUrl,
  validTile,
} from "../src/imagery.ts";
import { TileCache } from "../src/imagery-cache.ts";
import { RateLimiter } from "../src/limits.ts";
import { ImageCache } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";

const coverage = JSON.parse(
  readFileSync(join(import.meta.dirname, "../src/imagery-coverage.json"), "utf8"),
) as Coverage;
const sources = resolveSources(IMAGERY_SOURCES, coverage);

/** Tile containing a point. */
function tileAt(lon: number, lat: number, z: number): [number, number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n);
  return [z, x, y];
}

const pick = (lon: number, lat: number, z = 16) =>
  selectSource(sources, ...tileAt(lon, lat, z))?.id;

describe("tile → source", () => {
  it("picks the publisher of the area", () => {
    expect(pick(4.9, 52.37)).toBe("nl"); // Amsterdam
    expect(pick(6.958, 50.941)).toBe("de-nw"); // Köln
    expect(pick(4.4, 51.22)).toBe("be-vlg"); // Antwerpen
    expect(pick(4.352, 50.846)).toBe("be-vlg"); // Brussels (Flemish mosaic covers it)
    expect(pick(4.87, 50.46)).toBe("be-wal"); // Namur
    expect(pick(6.13, 49.61)).toBe("lu"); // Luxembourg
    expect(pick(11.575, 48.137)).toBe("de-by"); // München
    expect(pick(13.738, 51.05)).toBe("de-sn"); // Dresden
    expect(pick(10.135, 54.323)).toBe("de-sh"); // Kiel
    expect(pick(9.182, 48.776)).toBe("de-bw"); // Stuttgart
  });

  it("prefers city states over the state around them", () => {
    expect(pick(13.405, 52.52)).toBe("de-be"); // Berlin, inside Brandenburg's outline
    expect(pick(13.064, 52.396)).toBe("de-bb"); // Potsdam
    expect(pick(8.807, 53.075)).toBe("de-hb"); // Bremen, inside Niedersachsen's outline
    expect(pick(9.993, 53.551)).toBe("de-hh"); // Hamburg, next to Schleswig-Holstein
    expect(pick(9.735, 52.374)).toBe("de-ni"); // Hannover
  });

  it("has no imagery where no open source exists, outside the region or zoomed out", () => {
    expect(pick(6.996, 49.234)).toBeUndefined(); // Saarbrücken (disabled source)
    expect(pick(2.35, 48.86)).toBeUndefined(); // Paris
    expect(pick(4.9, 52.37, 8)).toBeUndefined();
    expect(pick(4.9, 52.37, 21)).toBeUndefined();
  });

  it("can enable a source that is off by default", () => {
    const withSaarland = resolveSources(IMAGERY_SOURCES, coverage, ["de-sl"]);
    expect(selectSource(withSaarland, ...tileAt(6.996, 49.234, 16))?.id).toBe("de-sl");
  });

  it("rejects invalid tiles", () => {
    expect(validTile(3, 8, 0)).toBe(false);
    expect(validTile(3, 7, 7)).toBe(true);
    expect(validTile(1.5, 0, 0)).toBe(false);
    expect(validTile(2, -1, 0)).toBe(false);
  });
});

describe("upstream URLs", () => {
  const byId = (id: string) => IMAGERY_SOURCES.find((s) => s.id === id) as ImagerySource;

  it("fills WMTS templates", () => {
    expect(upstreamUrl(byId("nl"), 15, 16830, 10768)).toBe(
      "https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/15/16830/10768.jpeg",
    );
    const vl = new URL(upstreamUrl(byId("be-vlg"), 16, 33568, 21876));
    expect(vl.searchParams.get("TILEMATRIX")).toBe("16");
    expect(vl.searchParams.get("TILEROW")).toBe("21876");
    expect(vl.searchParams.get("TILECOL")).toBe("33568");
  });

  it("builds WMS GetMap requests in Web Mercator", () => {
    const url = new URL(upstreamUrl(byId("de-nw"), 16, 33035, 21880));
    expect(url.origin + url.pathname).toBe("https://www.wms.nrw.de/geobasis/wms_nw_dop");
    const p = url.searchParams;
    expect(p.get("REQUEST")).toBe("GetMap");
    expect(p.get("CRS")).toBe("EPSG:3857");
    expect(p.get("LAYERS")).toBe("nw_dop_rgb");
    expect(p.get("WIDTH")).toBe("256");
    const [minX, minY, maxX, maxY] = (p.get("BBOX") ?? "").split(",").map(Number);
    expect((maxX ?? 0) - (minX ?? 0)).toBeCloseTo(611.5, 0); // z16 tile edge in metres
    expect((maxY ?? 0) - (minY ?? 0)).toBeCloseTo(611.5, 0);
  });

  it("tile geometry", () => {
    expect(tileCenter(0, 0, 0)).toEqual([0, 0]);
    const [minX, , maxX, maxY] = tileBbox3857(1, 1, 0);
    expect(minX).toBe(0);
    expect(maxX).toBeCloseTo(20037508.34, 1);
    expect(maxY).toBeCloseTo(20037508.34, 1);
  });

  it("only ever talks to whitelisted publishers over https", () => {
    for (const s of IMAGERY_SOURCES) {
      const url = new URL(upstreamUrl(s, 16, 33035, 21880));
      expect(url.protocol).toBe("https:");
    }
  });
});

describe("attribution in view", () => {
  it("lists the publishers visible in a view", () => {
    // Aachen: NRW, Netherlands (Vaals) and Belgium (Wallonia) meet here
    const ids = sourcesInView(sources, [5.95, 50.72, 6.15, 50.82], 13).map((s) => s.id);
    expect(ids).toContain("de-nw");
    expect(ids).toContain("nl");
    expect(ids).toContain("be-wal");
    expect(ids).not.toContain("de-by");
    // Berlin centre: Berlin's own imagery, not Brandenburg's
    expect(sourcesInView(sources, [13.38, 52.51, 13.42, 52.53], 15).map((s) => s.id)).toEqual([
      "de-be",
    ]);
    expect(sourcesInView(sources, [5.95, 50.72, 6.15, 50.82], 8)).toEqual([]);
  });

  it("fills in the year", () => {
    const nrw = IMAGERY_SOURCES.find((s) => s.id === "de-nw") as ImagerySource;
    expect(publicInfo(nrw, 2026).attribution).toBe("Land NRW (2026), dl-de/zero-2-0");
  });
});

describe("tile cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-imagery-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const nl = IMAGERY_SOURCES.find((s) => s.id === "nl") as ImagerySource;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

  function cache(
    fetchImpl: typeof fetch,
    extra: Partial<ConstructorParameters<typeof TileCache>[0]> = {},
  ) {
    return new TileCache({
      dir,
      maxBytes: 1024 * 1024,
      ttlMs: 60_000,
      userAgent: "test",
      concurrency: 2,
      ratePerSecond: 100,
      fetch: fetchImpl,
      ...extra,
    });
  }

  it("fetches once, then serves from disk; sends only our User-Agent", async () => {
    const calls: Array<{ url: string; headers: unknown }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers });
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const c = cache(fake);
    const [a, b] = await Promise.all([c.get(nl, 15, 1, 2), c.get(nl, 15, 1, 2)]);
    expect(a.status).toBe("ok");
    expect(b.status).toBe("ok");
    expect(calls).toHaveLength(1); // concurrent requests share one upstream fetch
    expect(calls[0]?.headers).toEqual({ "user-agent": "test" });
    const again = await c.get(nl, 15, 1, 2);
    expect(again.status === "ok" && again.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("refetches stale tiles but serves the stale copy when the publisher fails", async () => {
    let now = Date.now() + 120_000; // past the TTL of the tile stored above
    const failing = (async () => new Response("down", { status: 500 })) as unknown as typeof fetch;
    const c = cache(failing, { now: () => now });
    const result = await c.get(nl, 15, 1, 2);
    expect(result.status === "ok" && result.cached).toBe(true);
    now += 1;
    expect((await c.get(nl, 15, 9, 9)).status).toBe("error");
  });

  it("rejects non-image answers (e.g. WMS exception XML)", async () => {
    const xml = (async () =>
      new Response("<ServiceException/>", {
        headers: { "content-type": "text/xml" },
      })) as unknown as typeof fetch;
    expect((await cache(xml).get(nl, 15, 3, 3)).status).toBe("error");
  });

  it("says busy instead of flooding a publisher", async () => {
    const slow = (async () => {
      await new Promise((r) => setTimeout(r, 50));
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    }) as unknown as typeof fetch;
    const c = cache(slow, { concurrency: 1, ratePerSecond: 1, burst: 1, maxWaitMs: 0 });
    const results = await Promise.all([c.get(nl, 16, 1, 1), c.get(nl, 16, 2, 2)]);
    expect(results.map((r) => r.status).sort()).toEqual(["busy", "ok"]);
  });
});

describe("imagery HTTP API", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-imagery-api-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: new ImageCache(dir, 1024, "test"),
    imagery: {
      sources,
      tiles: {
        get: async () => ({
          status: "ok",
          cached: false,
          tile: { body: jpeg, contentType: "image/jpeg" },
        }),
      },
    },
  });

  it("serves tiles with the source, and an empty tile outside coverage", async () => {
    const [z, x, y] = tileAt(4.9, 52.37, 16);
    const res = await app.request(`/v1/imagery/${z}/${x}/${y}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-imagery-source")).toBe("nl");
    const [pz, px, py] = tileAt(2.35, 48.86, 16);
    const outside = await app.request(`/v1/imagery/${pz}/${px}/${py}`);
    expect(outside.status).toBe(200);
    expect(outside.headers.get("x-imagery-source")).toBe("none");
    expect((await app.request("/v1/imagery/16/abc/1")).status).toBe(404);
  });

  it("lists sources, all or in view", async () => {
    const all = (await (await app.request("/v1/imagery/sources")).json()) as {
      sources: Array<{ id: string; attribution: string }>;
      minZoom: number;
    };
    expect(all.sources.length).toBe(sources.length);
    expect(all.minZoom).toBe(11);
    const view = (await (
      await app.request("/v1/imagery/sources?bbox=4.85,52.33,4.95,52.4&zoom=14")
    ).json()) as { sources: Array<{ id: string }> };
    expect(view.sources.map((s) => s.id)).toEqual(["nl"]);
  });

  it("still lists the sources for a client that has used up its tiles", async () => {
    const limited = createApp({
      userAgent: "test",
      images: new ImageCache(dir, 1024, "test"),
      imagery: { sources, tiles: { get: async () => ({ status: "error" }) } },
      limits: { lookups: new RateLimiter(1, 0.001), tiles: new RateLimiter(1, 0.001) },
    } as never);
    const get = (path: string) =>
      limited.request(path, { headers: { "x-client-ip": "203.0.113.5" } });
    const [z, x, y] = tileAt(6.96, 50.94, 16);
    await get(`/v1/imagery/${z}/${x}/${y}`);
    expect((await get(`/v1/imagery/${z}/${x}/${y}`)).status).toBe(429);
    expect((await get(`/v1/imagery/history/2020/${z}/${x}/${y}`)).status).toBe(429);
    // the credit line for the view (the publishers' licences ask for it)
    const res = await get(`/v1/imagery/sources?bbox=6.95,50.93,6.97,50.95&zoom=16`);
    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { sources: Array<{ id: string }> }).sources.map((s) => s.id),
    ).toEqual(["de-nw"]);
  });
});
