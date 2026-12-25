import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIRES_PRECISION, type FiresResponse } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import {
  burntUrl,
  type Features,
  hotspotsUrl,
  parseBurnt,
  parseHotspots,
} from "../src/fires/effis.ts";
import { burntArea, FireStore, passesOf } from "../src/fires/store.ts";
import { ImageCache } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";

const fixture = (name: string): Features =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const hotspots = fixture("effis-hotspots.json");
const burnt = fixture("effis-burnt.json");
const BOX = { west: -24.6, south: 34.5, east: 34.7, north: 71.2 };
const NOW = Date.parse("2026-12-25T15:10:00Z");
const HOUR = 3_600_000;
const points = (line: string) => decodePolyline(line, FIRES_PRECISION);

describe("EFFIS's hotspots", () => {
  it("reads when which satellite saw them, in UTC", () => {
    const read = parseHotspots(hotspots);
    expect(read).toHaveLength(hotspots.features?.length as number);
    expect(read[0]).toEqual({
      at: Date.parse("2026-12-25T02:45:00Z"),
      satellite: "NOAA-20",
      lngLat: [-6.9757, 41.41392],
    });
    expect(new Set(read.map((h) => h.satellite))).toEqual(
      new Set(["NOAA-20", "NOAA-21", "Sentinel-3", "Aqua"]),
    );
  });

  it("leaves out what it can't read, and keeps a satellite it doesn't know", () => {
    const feature = (acq_at: unknown, coordinates: unknown, CLASS = "6HOURS_9") => ({
      properties: { acq_at, CLASS },
      geometry: { type: "Point", coordinates },
    });
    const read = parseHotspots({
      features: [
        feature("yesterday", [1, 2]),
        feature("2026-12-25 02:45:00", [1]),
        feature("2026-12-25 02:45:00", [200, 2]),
        { properties: null, geometry: null },
        feature("2026-12-25 02:45:00", [1, 2]),
      ],
    });
    expect(read).toEqual([{ at: Date.parse("2026-12-25T02:45Z"), satellite: "", lngLat: [1, 2] }]);
  });

  it("doesn't take another answer for a day without fires", () => {
    expect(() => parseHotspots({ error: "busy" } as Features)).toThrow("no features");
    expect(() => parseBurnt({} as Features)).toThrow("no features");
  });

  it("puts those of one pass together, and marks where it is hot all year", () => {
    const passes = passesOf(parseHotspots(hotspots));
    expect(passes.map((p) => p.at)).toEqual(
      passes
        .map((p) => p.at)
        .sort()
        .reverse(),
    );
    // (a steel works in Asturias that NASA's file of 2025 has as a fixed source)
    const steel = passes.find((p) => p.satellite === "Aqua");
    expect(points(steel?.usual ?? "")).toEqual([[-5.721, 43.529]]);
    expect(steel?.spots).toBe("");
    expect(points(passes.find((p) => p.at.includes("02:45"))?.spots ?? "")).toEqual([
      [-7.554, 39.974],
      [-6.976, 41.414],
    ]);
  });
});

describe("EFFIS's burnt areas", () => {
  it("reads days, size and outline, and sends far fewer points", () => {
    const [first, , multi] = parseBurnt(burnt);
    if (!first || !multi) throw new Error("the fixture has three");
    expect(burntArea(first)).toMatchObject({
      id: "871813",
      from: "2026-12-14",
      to: "2026-12-14",
      mapped: "2026-12-15",
      hectares: 5,
    });
    expect(burntArea(multi).shape).toHaveLength(multi.polygons.length);
    const ring = points(burntArea(first).shape[0]?.[0] ?? "");
    // (a small area stays an area)
    expect(ring.length).toBeGreaterThan(2);
    const [x, y] = first.polygons.flat(2)[0] ?? [0, 0];
    for (const p of ring) expect(Math.hypot(p[0] - x, p[1] - y)).toBeLessThan(0.01);
  });
});

/** EFFIS as it answers, with what it was asked. */
function effis(answers: { hotspots?: Features; burnt?: (filter: string) => Features } = {}) {
  const asked: URL[] = [];
  const fetcher = (async (input: string) => {
    const url = new URL(input);
    asked.push(url);
    const filter = url.searchParams.get("filter");
    const body = filter ? (answers.burnt?.(filter) ?? burnt) : (answers.hotspots ?? hotspots);
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  return { asked, fetcher };
}

describe("the wildfire map", () => {
  it("answers with what is young enough, and when EFFIS was asked", async () => {
    const { fetcher } = effis();
    const store = new FireStore("test", () => BOX, fetcher);
    // (not an empty map before EFFIS answered)
    expect(store.answer(NOW)).toBeUndefined();
    await store.readHotspots(NOW);
    await store.readBurnt(NOW);
    const answerAt = (now: number) => store.answer(now) as FiresResponse;
    const answer = answerAt(NOW);
    expect(answer.bounds).toEqual([-24.6, 34.5, 34.7, 71.2]);
    expect(answer.checked).toBe("2026-12-25T15:10:00.000Z");
    expect(answer.passes.map((p) => p.satellite)).toContain("Sentinel-3");
    // (the third burnt in August)
    expect(answer.burnt.map((b) => b.id)).toEqual(["871813", "871738"]);
    expect(answerAt(NOW + 9 * HOUR).passes.length).toBeLessThan(answer.passes.length);
    expect(answerAt(NOW + 24 * HOUR).passes).toEqual([]);
    expect(answerAt(NOW + 25 * 24 * HOUR).burnt).toEqual([]);

    const [spots, areas] = store.feeds().map((f) => f.status);
    expect(spots).toMatchObject({ id: "fires-hotspots", dataAt: answer.passes[0]?.at });
    expect(areas).toMatchObject({ id: "fires-burnt", itemCount: 3 });
  });

  it("reads the burnt areas of a month in pieces, then only what changed, and all again a day later", async () => {
    let gone = false;
    const { asked, fetcher } = effis({
      burnt: () => (gone ? { features: burnt.features?.slice(1) ?? [] } : burnt),
    });
    const store = new FireStore("test", () => BOX, fetcher);
    await store.readHotspots(NOW);
    asked.length = 0;
    await store.readBurnt(NOW);
    const pieces = asked.length;
    expect(pieces).toBeGreaterThan(5);
    gone = true;
    await store.readBurnt(NOW + 3 * HOUR);
    expect(asked).toHaveLength(pieces + 1);
    expect(asked.at(-1)?.searchParams.get("filter")).toContain("LASTUPDATE");
    expect(store.answer(NOW)?.burnt).toHaveLength(2);
    // EFFIS took one back
    await store.readBurnt(NOW + 25 * HOUR);
    expect(asked).toHaveLength(2 * pieces + 1);
    expect(store.answer(NOW)?.burnt.map((b) => b.id)).toEqual(["871738"]);
  });

  it("keeps what it had when EFFIS fails, with its age", async () => {
    let up = true;
    const { fetcher } = effis();
    const store = new FireStore("test", () => BOX, (async (url: string) =>
      up ? fetcher(url) : new Response("<ExceptionReport/>")) as typeof fetch);
    await store.readHotspots(NOW);
    up = false;
    await expect(store.readHotspots(NOW + HOUR)).rejects.toThrow();
    const answer = store.answer(NOW + HOUR);
    expect(answer?.checked).toBe("2026-12-25T15:10:00.000Z");
    expect(answer?.passes).not.toEqual([]);
    expect(store.feeds()[0]?.status.lastError).toBeTruthy();
  });

  it("asks for the region's box, latitude first", () => {
    expect(new URL(hotspotsUrl(BOX)).searchParams.get("bbox")).toBe(
      "34.5,-24.6,71.2,34.7,urn:ogc:def:crs:EPSG::4326",
    );
    const filter = new URL(burntUrl(BOX, "FINALDATE", NOW, NOW + HOUR)).searchParams.get("filter");
    expect(filter).toContain("<gml:lowerCorner>34.5 -24.6</gml:lowerCorner>");
    expect(filter).toContain("<fes:Literal>2026-12-25 15:10:00</fes:Literal>");
  });

  it("is what /v1/fires answers", async () => {
    const deps = {
      images: new ImageCache(tmpdir(), 0, "test"),
      userAgent: "test",
      secret: "s",
      publicPrefix: "",
    };
    const { fetcher } = effis();
    const fires = new FireStore("test", () => BOX, fetcher);
    const app = createApp({ ...deps, fires });
    expect((await app.request("/v1/fires")).status).toBe(503);
    await fires.readHotspots();
    const res = await app.request("/v1/fires");
    expect(((await res.json()) as FiresResponse).checked).toBeTruthy();
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect((await createApp(deps).request("/v1/fires")).status).toBe(503);
  });
});
