import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeChains, parseDwd, WarningStore } from "../src/weather/dwd.ts";

const fc = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "dwd-warnings.json"), "utf8"),
);

describe("DWD weather warnings (real, trimmed sample)", () => {
  it("keeps moderate and stronger warnings with their texts", () => {
    const areas = parseDwd(fc);
    expect(areas.map((a) => a.warning.severity).sort()).toEqual(["moderate", "severe"]);
    const w = areas[0]?.warning;
    expect(w?.headline).toMatch(/^Amtliche/);
    expect(w?.group).toMatch(/^[A-Z]+$/);
    expect(w?.source).toBe("dwd");
  });

  it("finds warnings at a point inside the area and drops expired ones", () => {
    const areas = parseDwd(fc);
    const store = new WarningStore("test");
    store.set(areas);
    const first = areas[0];
    if (!first) throw new Error("fixture");
    // a vertex-average point of the first ring is inside these compact municipality areas
    const ring = first.polygons[0]?.[0] ?? [];
    const inside: [number, number] = [
      ring.reduce((s, p) => s + p[0], 0) / ring.length,
      ring.reduce((s, p) => s + p[1], 0) / ring.length,
    ];
    const onset = first.warning.onset ? Date.parse(first.warning.onset) : Date.now();
    expect(store.at([inside], onset + 60_000).warnings.map((w) => w.id)).toContain(
      first.warning.id,
    );
    expect(store.at([[0, 0]], onset).warnings).toEqual([]);
    const afterExpiry = first.warning.expires
      ? Date.parse(first.warning.expires) + 1
      : Number.MAX_SAFE_INTEGER;
    expect(store.at([inside], afterExpiry).warnings.map((w) => w.id)).not.toContain(
      first.warning.id,
    );
  });
});

describe("KNMI warnings", () => {
  it("reads warnings in force with their area and both languages, not expired ones", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { parseKnmi } = await import("../src/weather/dwd.ts");
    const json = JSON.parse(
      readFileSync(join(import.meta.dirname, "fixtures/knmi-warnings.json"), "utf8"),
    );
    // the fixture's only warning has expired
    expect(parseKnmi(json)).toEqual([]);
    json.warnings[0].status = "active";
    const [area] = parseKnmi(json);
    expect(area?.warning).toMatchObject({
      source: "knmi",
      group: "SLIPPERINESS",
      severity: "moderate",
      lang: "nl",
    });
    expect(area?.warning.translations?.en?.headline).toMatch(/icy road/);
    expect(area?.polygons.length).toBeGreaterThan(0);
  });
});

describe("GeoSphere Austria warnings (real, trimmed sample)", async () => {
  const { parseGeosphere, austriaLambertToWgs84 } = await import("../src/weather/geosphere.ts");
  const fc = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", "geosphere-warnings.json"), "utf8"),
  );

  it("projects Austria Lambert to WGS84 as PROJ does", () => {
    // reference values: gdaltransform -s_srs EPSG:31287 -t_srs EPSG:4326
    const cases: Array<[number, number, number, number]> = [
      [625350, 482209, 16.3655767545266, 48.1996084625364],
      [400000, 400000, 13.3325941282416, 47.4994821366219],
      [107778, 286080, 9.52999347887758, 46.409994079874],
      [694883, 505953, 17.3163535144134, 48.3847773718637],
    ];
    for (const [x, y, lon, lat] of cases) {
      const [gotLon, gotLat] = austriaLambertToWgs84(x, y);
      // 1e-5° is about a metre
      expect(Math.abs(gotLon - lon)).toBeLessThan(1e-5);
      expect(Math.abs(gotLat - lat)).toBeLessThan(1e-5);
    }
  });

  it("reads each warning with its type, level, times and area", () => {
    const areas = parseGeosphere(fc);
    expect(areas.map((a) => a.warning)).toEqual([
      {
        id: "geosphere:w4890c0v1",
        group: "WIND",
        severity: "moderate",
        headline: "",
        source: "geosphere",
        lang: "de",
        onset: "2026-12-11T06:00:00.000Z",
        expires: "2026-12-11T19:00:00.000Z",
      },
      {
        id: "geosphere:gwa982212",
        group: "THUNDERSTORM",
        severity: "moderate",
        headline: "",
        source: "geosphere",
        lang: "de",
        onset: "2026-12-11T10:00:00.000Z",
        expires: "2026-12-11T11:00:00.000Z",
      },
    ]);
    const store = new WarningStore("test");
    (store as unknown as { geosphere: typeof areas }).geosphere = areas;
    const during = Date.parse("2026-12-11T12:00:00Z");
    // Vienna's centre is in the wind warning, Salzburg isn't
    expect(store.at([[16.3725, 48.2085]], during).warnings.map((w) => w.id)).toEqual([
      "geosphere:w4890c0v1",
    ]);
    expect(store.at([[13.0433, 47.8095]], during).warnings).toEqual([]);
  });

  it("leaves out unknown levels", () => {
    const one = structuredClone(fc);
    one.features[0].properties.wlevel = 0;
    expect(parseGeosphere(one)).toHaveLength(1);
  });
});

describe("MeteoLux warnings (hand-written in the API's structure)", async () => {
  const { parseMeteolux, clipRing, regionRings, METEOLUX_SPLIT_LAT } = await import(
    "../src/weather/meteolux.ts"
  );
  const json = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", "meteolux-warnings.json"), "utf8"),
  );
  const coverage = JSON.parse(
    readFileSync(join(import.meta.dirname, "..", "src", "imagery-coverage.json"), "utf8"),
  );
  const lu = coverage.LU as Array<Array<[number, number]>>;

  it("cuts a ring at a parallel", () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ];
    expect(clipRing(square, 1, true)).toEqual([
      [2, 1],
      [2, 2],
      [0, 2],
      [0, 1],
    ]);
    expect(clipRing(square, 1, false)).toEqual([
      [0, 0],
      [2, 0],
      [2, 1],
      [0, 1],
    ]);
    expect(clipRing(square, 3, true)).toEqual([]);
    expect(regionRings(lu, "elsewhere")).toEqual([]);
    expect(regionRings(lu, "north")[0]?.every((p) => p[1] >= METEOLUX_SPLIT_LAT)).toBe(true);
  });

  it("reads weather warnings with their texts in three languages, not floods", () => {
    const areas = parseMeteolux(json, lu);
    expect(areas.map((a) => a.warning)).toEqual([
      {
        id: "meteolux:north:2:3:2026-12-12T06:00:00",
        group: "WIND",
        severity: "severe",
        headline: "Rafales de vent jusqu'à 100 km/h sur les hauteurs.",
        source: "meteolux",
        lang: "fr",
        translations: { de: { headline: "Windböen bis 100 km/h in höheren Lagen." } },
        // local time without a zone: Luxembourg is UTC+1 in December
        onset: "2026-12-12T05:00:00.000Z",
        expires: "2026-12-12T17:00:00.000Z",
      },
      {
        id: "meteolux:all:5:2:2026-12-12T00:00:00+01:00",
        group: "SLIPPERINESS",
        severity: "moderate",
        headline: "Risque de verglas.",
        source: "meteolux",
        lang: "fr",
        translations: {
          de: { headline: "Glättegefahr." },
          en: { headline: "Risk of black ice." },
        },
        onset: "2026-12-11T23:00:00.000Z",
        expires: "2026-12-12T23:00:00.000Z",
      },
    ]);
  });

  it("finds a region's warning only in that region", () => {
    const store = new WarningStore("test", fetch, lu);
    (store as unknown as { meteolux: unknown }).meteolux = parseMeteolux(json, lu);
    const during = Date.parse("2026-12-12T10:00:00Z");
    const ids = (pt: [number, number]) => store.at([pt], during).warnings.map((w) => w.id);
    // Clervaux (north): wind and ice; Luxembourg City (south): only the country-wide ice
    expect(ids([6.03, 50.055])).toEqual([
      "meteolux:north:2:3:2026-12-12T06:00:00",
      "meteolux:all:5:2:2026-12-12T00:00:00+01:00",
    ]);
    expect(ids([6.13, 49.611])).toEqual(["meteolux:all:5:2:2026-12-12T00:00:00+01:00"]);
    // Trier, across the border: none
    expect(ids([6.64, 49.75])).toEqual([]);
  });

  it("asks both regions in three languages", async () => {
    const asked: string[] = [];
    const fake = (async (url: string) => {
      asked.push(url);
      const lang = new URL(url).searchParams.get("lang") as "fr" | "de" | "en";
      return new Response(JSON.stringify(json[lang] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    await store.refreshMeteolux();
    expect(asked).toHaveLength(6);
    expect(store.at([[6.03, 50.055]], Date.parse("2026-12-12T10:00:00Z")).warnings).toHaveLength(2);
  });

  it("takes a region's warnings when only a translation failed", async () => {
    const fake = (async (url: string) => {
      const lang = new URL(url).searchParams.get("lang") as "fr" | "de" | "en";
      if (lang === "en") throw new Error("timeout");
      return new Response(JSON.stringify(json[lang] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    await expect(store.refreshMeteolux()).rejects.toThrow(/translations missing/);
    const at = Date.parse("2026-12-12T10:00:00Z");
    const warnings = store.at([[6.03, 50.055]], at).warnings;
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.translations?.en).toBeUndefined();
  });

  it("keeps the last warnings when a region has no answer at all", async () => {
    const ok = (async (url: string) => {
      const lang = new URL(url).searchParams.get("lang") as "fr" | "de" | "en";
      return new Response(JSON.stringify(json[lang] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    let down = false;
    const fake = (async (url: string) => {
      if (down && url.includes("lat=49.611")) return new Response("", { status: 503 });
      return ok(url);
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    await store.refreshMeteolux();
    down = true;
    await expect(store.refreshMeteolux()).rejects.toThrow(/HTTP 503/);
    const at = Date.parse("2026-12-12T10:00:00Z");
    expect(store.at([[6.13, 49.611]], at).warnings).toHaveLength(1);
  });
});

describe("chains of warnings", () => {
  const storm = (id: string, onset: string, expires: string, severity = "moderate" as const) => ({
    id,
    group: "THUNDERSTORM",
    severity,
    headline: "",
    source: "geosphere" as const,
    onset,
    expires,
  });

  it("makes one warning of hourly links back to back, not of a gap or another level", () => {
    const merged = mergeChains([
      storm("b", "2026-12-12T06:00:00Z", "2026-12-12T07:00:00Z"),
      storm("a", "2026-12-12T05:00:00Z", "2026-12-12T06:00:00Z"),
      storm("c", "2026-12-12T07:00:00Z", "2026-12-12T08:00:00Z"),
      storm("d", "2026-12-12T10:00:00Z", "2026-12-12T11:00:00Z"),
      storm("e", "2026-12-12T06:00:00Z", "2026-12-12T07:00:00Z", "severe" as "moderate"),
    ]);
    expect(merged.map((w) => [w.id, w.onset, w.expires])).toEqual([
      ["a", "2026-12-12T05:00:00Z", "2026-12-12T08:00:00Z"],
      ["e", "2026-12-12T06:00:00Z", "2026-12-12T07:00:00Z"],
      ["d", "2026-12-12T10:00:00Z", "2026-12-12T11:00:00Z"],
    ]);
  });
});
