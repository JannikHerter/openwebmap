import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Position,
  WARNINGS_MAP_PRECISION,
  type WarningAreasResponse,
  type WarningsMapResponse,
  type WeatherWarning,
} from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server.ts";
import { DWD_WARNINGS_URL, WARNING_SOURCES, WarningStore } from "../src/weather/dwd.ts";
import { type DrawnWarning, type MapFeed, WarningsMap } from "../src/weather/map.ts";
import { MeteoAlarm } from "../src/weather/meteoalarm.ts";
import { loadOsmAreas } from "../src/weather/osm-areas.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const NOW = Date.parse("2026-12-21T23:00:00Z");
const MINUTE = 60_000;

/** A circle of `n` points, `r` degrees around a point. */
const circle = (x: number, y: number, r: number, n = 400): Position[] =>
  Array.from({ length: n + 1 }, (_, i) => [
    x + r * Math.cos((2 * Math.PI * (i % n)) / n),
    y + r * Math.sin((2 * Math.PI * (i % n)) / n),
  ]);

const warned = (
  id: string,
  polygons: Position[][][],
  severity: WeatherWarning["severity"] = "moderate",
): DrawnWarning => ({
  warning: { id, group: "WIND", severity, headline: "Sturm", description: "Text", source: "dwd" },
  parts: [{ area: {}, polygons: () => polygons }],
});

const feed = (country: string, more: Partial<MapFeed> = {}): MapFeed => ({
  source: "meteoalarm",
  country,
  checked: NOW - MINUTE,
  missing: false,
  ...more,
});
const build = (warnings: DrawnWarning[], maxPoints?: number) =>
  new WarningsMap().build({ warnings, feeds: [], countries: [] }, NOW, maxPoints);
const ringsOf = (map: WarningsMapResponse, i: number) =>
  map.shapes[i]?.map((rings) => rings.map((r) => decodePolyline(r, WARNINGS_MAP_PRECISION))) ?? [];

describe("the areas on the map", () => {
  it("sends far fewer points, none of them off by more than the tolerance, and no texts", () => {
    const map = build([warned("a", [[circle(10, 50, 0.5), circle(10, 50, 0.1)]])]);
    const [[outer = [], hole = []] = []] = ringsOf(map, 0);
    expect(outer.length).toBeLessThan(60);
    expect(hole.length).toBeGreaterThan(4);
    for (const [x, y] of outer) expect(Math.hypot(x - 10, y - 50)).toBeCloseTo(0.5, 2);
    expect(map.warnings).toEqual([
      { id: "a", group: "WIND", severity: "moderate", source: "dwd", shape: 0 },
    ]);
  });

  it("sends an area once that several warnings share, and draws the most severe last", () => {
    const area = [[circle(10, 50, 0.5)]];
    const map = build([
      warned("red", area, "extreme"),
      warned("yellow", area),
      warned("orange", area, "severe"),
    ]);
    expect(map.shapes).toHaveLength(1);
    expect(map.warnings.map((w) => w.id)).toEqual(["yellow", "orange", "red"]);
  });

  it("makes everything coarser when there is too much, and loses no small area", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      warned(`w${i}`, [[circle(i, 50, 0.4)], [circle(i, 52, 0.02)]]),
    );
    const points = (map: WarningsMapResponse) =>
      map.shapes.reduce((n, _, i) => n + ringsOf(map, i).flat(2).length, 0);
    const fine = build(many);
    const coarse = build(many, 500);
    expect(points(fine)).toBeGreaterThan(500);
    expect(points(coarse)).toBeLessThanOrEqual(500);
    for (const map of [fine, coarse])
      for (let i = 0; i < 30; i++) expect(ringsOf(map, i)).toHaveLength(2);
  });

  it("simplifies an area once, however many warnings and answers need it", () => {
    let read = 0;
    const part = (x: number) => ({
      area: {},
      polygons: () => {
        read++;
        return [[circle(x, 50, 0.4)]];
      },
    });
    const parts = [part(10), part(12), part(14)];
    const warnings = Array.from({ length: 100 }, (_, i) => ({
      warning: warned(`w${i}`, []).warning,
      parts: i % 2 ? parts : parts.slice(1),
    }));
    const store = new WarningsMap();
    const input = { warnings, feeds: [], countries: [] };
    const first = store.build(input, NOW, 50);
    expect(store.build(input, NOW, 50)).toEqual(first);
    expect(first.shapes.map((shape) => shape.length)).toEqual([2, 3]);
    expect(read).toBe(3);
  });

  it("keeps a warning whose whole area is tiny", () => {
    const [[ring = []] = []] = ringsOf(build([warned("a", [[circle(7.42, 43.73, 0.001, 8)]])]), 0);
    expect(ring.length).toBeGreaterThan(3);
  });
});

describe("countries the map can't show", () => {
  const gaps = (feeds: MapFeed[], countries: string[]) =>
    new WarningsMap()
      .build({ warnings: [], feeds, countries }, NOW)
      .gaps.filter((g) => countries.includes(g.country))
      .map((g) => [g.country, g.why]);

  it("tells why, and leaves out those without a warning", () => {
    const found = gaps(
      [
        feed("ch"),
        feed("be", { missing: true }),
        feed("fr", { checked: undefined }),
        feed("si", { checked: NOW - 11 * MINUTE }),
        feed("de", { source: "dwd", checked: NOW - 11 * MINUTE }),
        feed("nl", { source: "knmi", checked: NOW - 60 * MINUTE }),
      ],
      ["ch", "be", "fr", "si", "de", "nl", "xk"],
    );
    expect(Object.fromEntries(found)).toEqual({
      be: "areas",
      fr: "old",
      si: "old",
      nl: "old",
      xk: "none",
    });
    // a legend names only a few: the large countries first
    expect(found[0]?.[0]).toBe("fr");
  });

  it("tells a client that asks where only the coast is missing; a country's land comes first", () => {
    const input = {
      warnings: [],
      feeds: [
        feed("pl", { coast: true }),
        feed("es", { coast: true, missing: true }),
        feed("lv", { coast: true, checked: NOW - 11 * MINUTE }),
      ],
      countries: ["pl", "es", "lv"],
    };
    const why = (coast?: boolean) => {
      const { gaps } = new WarningsMap().build({ ...input, ...(coast ? { coast } : {}) }, NOW);
      return Object.fromEntries(
        gaps.filter((g) => input.countries.includes(g.country)).map((g) => [g.country, g.why]),
      );
    };
    expect(why(true)).toEqual({ pl: "coast", es: "areas", lv: "old" });
    expect(why()).toEqual({ pl: "areas", es: "areas", lv: "old" });
  });

  it("has an outline for each, and names the neighbours we don't serve too", () => {
    const map = new WarningsMap().build(
      { warnings: [], feeds: [feed("de"), feed("ua")], countries: ["de", "va"] },
      NOW,
    );
    expect(map.gaps.find((g) => g.country === "de")).toBeUndefined();
    expect(map.gaps.find((g) => g.country === "ua")?.why).toBe("none");
    for (const g of map.gaps) expect(g.shape.length, g.country).toBeGreaterThan(0);
  });

  it("gives the age of each publisher: the oldest of its countries that count", () => {
    const { checked } = new WarningsMap().build(
      {
        warnings: [],
        feeds: [
          feed("ch", { checked: NOW - 2 * MINUTE }),
          feed("si", { checked: NOW - 5 * MINUTE }),
          feed("fr", { checked: NOW - 30 * MINUTE }),
          feed("de", { source: "dwd" }),
        ],
        countries: ["ch", "si", "fr", "de"],
      },
      NOW,
    );
    expect(checked).toEqual({
      meteoalarm: new Date(NOW - 5 * MINUTE).toISOString(),
      dwd: new Date(NOW - MINUTE).toISOString(),
    });
  });
});

describe("GET /v1/warnings/map and /areas", async () => {
  const feedXml = (entries: string) => `<feed>${entries}</feed>`;
  const entry = (country: string, id: string, area: string) =>
    `<entry>${area}<expires>2026-12-22T07:00:00Z</expires><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-${country}/${id}"/></entry>`;
  const answers: Record<string, string> = {
    [DWD_WARNINGS_URL]: JSON.stringify({ features: [] }),
    "https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-switzerland": feedXml(
      entry("switzerland", "ice", "<polygon/>"),
    ),
    "https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-belgium": feedXml(
      entry("belgium", "x", "<geocode><valueName>EMMA_ID</valueName><value>BE1</value></geocode>"),
    ),
    "https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland/ice":
      fixture("meteoalarm-cap.xml"),
  };
  const impl = (async (url: string) =>
    new Response(answers[url] ?? "", { status: answers[url] ? 200 : 404 })) as typeof fetch;
  const store = new MeteoAlarm(["ch", "li", "be", "fr"], "test", impl);
  await store.poll(NOW);
  const warnings = new WarningStore("test", impl, [], { store, own: [], asked: [] });
  const map = warnings.onMap(["ch", "li", "be", "fr"], WARNING_SOURCES, { now: NOW });
  const gap = (code: string) => map.gaps.find((g) => g.country === code)?.why;

  it("shows a country whose warnings have areas, and marks the others", () => {
    expect(map.warnings.length).toBeGreaterThan(0);
    expect(map.warnings[0]).toMatchObject({ source: "meteoalarm", issuer: "MeteoSwiss" });
    expect(map.warnings[0]?.issued).toBeTruthy();
    expect([gap("ch"), gap("li"), gap("be"), gap("fr")]).toEqual([
      undefined,
      undefined,
      "areas",
      "old",
    ]);
  });

  it("reports missing areas and a stale feed at the queried points, keeping unexpired warnings", () => {
    const points: Position[] = [
      [4.35, 50.85],
      [9.52, 47.14],
    ];
    expect(warnings.at(points, NOW).coverage).toEqual(["areas", "covered"]);
    const later = warnings.at(points, NOW + 11 * MINUTE);
    expect(later.coverage).toEqual(["old", "old"]);
    expect(later.warnings[0]?.issuer).toBe("MeteoSwiss");
  });

  it("gives a client that can't credit a publisher neither its warnings nor an empty map", () => {
    const without = warnings.onMap(["ch"], ["dwd"], { now: NOW });
    expect(without.warnings).toEqual([]);
    expect(without.gaps.find((g) => g.country === "ch")?.why).toBe("none");
  });

  it("has the texts and the area as published for a tap", () => {
    const { id } = map.warnings[0] as { id: string };
    const { warnings: full, areas } = warnings.areasOf([id, "gone"], NOW);
    expect(full).toHaveLength(1);
    expect(full[0]?.headline).toBeTruthy();
    const published = [...store.warnings(NOW)].find((w) => w.warning.id === id);
    expect(areas[0]?.[0]?.[0]?.length).toBe(
      (published?.shapes[0]?.polygons[0]?.[0]?.length ?? 0) / 2,
    );
  });

  it("has every area of an id that DWD gives to several", async () => {
    const at = (x: number) => ({
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [x, 50],
            [x + 1, 50],
            [x + 1, 51],
            [x, 50],
          ],
        ],
      },
      properties: { IDENTIFIER: "one", SEVERITY: "Moderate", STATUS: "Actual", HEADLINE: "Wind" },
    });
    const dwd = new WarningStore("test", (async () =>
      Response.json({ features: [at(8), at(12)] })) as typeof fetch);
    await dwd.refresh();
    const { warnings: texts, areas } = dwd.areasOf(["one"], NOW);
    expect(texts).toHaveLength(1);
    expect(areas.map((polygons) => polygons[0]?.[0]?.[0])).toEqual([
      [8, 50],
      [12, 50],
    ]);
  });

  it("sends an area once that several of the warnings share", async () => {
    const osm = loadOsmAreas();
    const code = "<geocode><valueName>NUTS3</valueName><value>BG411</value></geocode>";
    const cap = fixture("meteoalarm-cap.xml").replace(/<polygon>[^<]*<\/polygon>/g, code);
    const entry = (id: string) =>
      `<entry>${code}<expires>2026-12-22T07:00:00Z</expires><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-bulgaria/${id}"/></entry>`;
    const feed = `<feed>${["a", "b", "c"].map(entry).join("")}</feed>`;
    const answer = (async (url: string) =>
      new Response(url.includes("feeds-bulgaria") ? cap : feed)) as typeof fetch;
    const store = new MeteoAlarm(["bg"], "test", answer, osm);
    await store.poll(NOW);
    const all = new WarningStore("test", answer, [], { store, own: [], asked: [] });
    const ids = ["a", "b", "c"].map((id) => `meteoalarm:${id}:0`);
    expect(all.onMap(["bg"], ["meteoalarm"], { now: NOW }).warnings).toHaveLength(3);
    expect(all.areasOf(ids, NOW).areas).toHaveLength(1);
  });

  it("answers over HTTP, for a short time only", async () => {
    const app = createApp({ warnings } as Parameters<typeof createApp>[0]);
    const res = await app.request("/v1/warnings/map?sources=dwd,meteoalarm");
    expect(res.headers.get("cache-control")).toBe("public, max-age=30");
    expect(((await res.json()) as WarningsMapResponse).gaps.length).toBeGreaterThan(0);
    const areas = await app.request("/v1/warnings/areas?id=gone");
    expect((await areas.json()) as WarningAreasResponse).toEqual({ warnings: [], areas: [] });
    expect((await app.request("/v1/warnings/areas")).status).toBe(400);
    // switched off: not an empty map, which would look like no warning
    const off = createApp({} as Parameters<typeof createApp>[0]);
    expect((await off.request("/v1/warnings/map")).status).toBe(503);
  });
});
