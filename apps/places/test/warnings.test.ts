import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server.ts";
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

  it("reads a region in capitals and a warning without a group; counts the ones left out", () => {
    const w = {
      level: 3,
      type: 2,
      region: "North",
      datetimeStart: "2026-12-12T06:00:00",
      description: "Rafales",
    };
    const stats = { unknown: 0 };
    const odd = [
      { ...w, type: 5, group: 7 },
      { ...w, type: 6, region: "east", group: 0 },
    ];
    const areas = parseMeteolux(
      { fr: [w, ...odd], de: odd.map((v) => ({ ...v, description: "Böen" })) },
      lu,
      stats,
    );
    expect(areas.map((a) => a.warning.id)).toEqual(["meteolux:north:2:3:2026-12-12T06:00:00"]);
    // the unknown group, and the region "east" (no area to show it in): once, in two languages
    expect(stats.unknown).toBe(2);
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
    await expect(store.refreshMeteolux()).rejects.toThrow(/not all answered/);
    const at = Date.parse("2026-12-12T10:00:00Z");
    const warnings = store.at([[6.03, 50.055]], at).warnings;
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.translations?.en).toBeUndefined();
  });

  it("keeps a region's own last warnings when its point has no answer, and updates the other", async () => {
    // as the API answers: a point's own region and the warnings for all of Luxembourg
    const answer = (url: string, list: unknown) => {
      const q = new URL(url).searchParams;
      const lang = q.get("lang") as "fr" | "de" | "en";
      const region = q.get("lat") === "49.611" ? "south" : "north";
      const own = ((json[lang] ?? []) as Array<{ region: string }>).filter(
        (v) => v.region === region || v.region === "all",
      );
      return new Response(JSON.stringify(list ?? own), { status: 200 });
    };
    let phase = 0;
    const fake = (async (url: string) => {
      const south = url.includes("lat=49.611");
      if (phase === 1 && south) return new Response("", { status: 503 });
      // the second poll: the north's warnings ended (an empty answer)
      return answer(url, phase === 1 ? [] : undefined);
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    await store.refreshMeteolux();
    phase = 1;
    await expect(store.refreshMeteolux()).rejects.toThrow(/HTTP 503/);
    const at = Date.parse("2026-12-12T10:00:00Z");
    // the north answered without warnings: its own one and the one for all of Luxembourg
    // ended; the south (down) keeps only its own
    expect(store.at([[6.13, 49.611]], at).warnings.map((w) => w.id)).toEqual([]);
    expect(store.at([[6.03, 50.055]], at).warnings.map((w) => w.id)).toEqual([]);
  });

  // a wind warning for the south only (the fixture's south warning is a flood: left out)
  const southWind = {
    datetimeStart: "2026-12-12T06:00:00",
    datetimeEnd: "2026-12-12T18:00:00",
    level: 2,
    type: 2,
    group: 0,
    region: "south",
    description: "Rafales de vent.",
  };
  const isSouth = (url: string) => url.includes("lat=49.611");

  it("keeps the south's own warning while its point is down", async () => {
    let phase = 0;
    const fake = (async (url: string) => {
      if (phase === 1 && isSouth(url)) return new Response("", { status: 503 });
      return new Response(JSON.stringify(isSouth(url) && phase === 0 ? [southWind] : []), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    await store.refreshMeteolux();
    phase = 1;
    await expect(store.refreshMeteolux()).rejects.toThrow(/HTTP 503/);
    const at = Date.parse("2026-12-12T10:00:00Z");
    expect(store.at([[6.13, 49.611]], at).warnings.map((w) => w.id)).toEqual([
      "meteolux:south:2:2:2026-12-12T06:00:00",
    ]);
    expect(store.at([[6.03, 50.055]], at).warnings).toEqual([]);
  });

  it("publishes a region as soon as its point answered, not after the other one's timeout", async () => {
    let release = () => {};
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = (async (url: string) => {
      if (isSouth(url)) {
        await hanging;
        return new Response("[]", { status: 200 });
      }
      const lang = new URL(url).searchParams.get("lang") as "fr" | "de" | "en";
      return new Response(JSON.stringify(json[lang] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const store = new WarningStore("test", fake, lu);
    let done = false;
    const poll = store.refreshMeteolux().then(() => {
      done = true;
    });
    const at = Date.parse("2026-12-12T10:00:00Z");
    try {
      await vi.waitFor(() => expect(store.at([[6.03, 50.055]], at).warnings).toHaveLength(2));
      expect(done).toBe(false);
    } finally {
      release();
      await poll;
    }
    expect(done).toBe(true);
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

  it("doesn't join links whose texts differ", () => {
    const a = { ...storm("a", "2026-12-12T05:00:00Z", "2026-12-12T06:00:00Z"), instruction: "x" };
    const b = { ...storm("b", "2026-12-12T06:00:00Z", "2026-12-12T07:00:00Z"), instruction: "y" };
    expect(mergeChains([a, b]).map((w) => w.id)).toEqual(["a", "b"]);
  });

  it("doesn't join warnings for different points of a route", () => {
    const a = storm("a", "2026-12-12T05:00:00Z", "2026-12-12T06:00:00Z");
    const b = storm("b", "2026-12-12T06:00:00Z", "2026-12-12T07:00:00Z");
    const where = new Map<unknown, string>([
      [a, "10"],
      [b, "01"],
    ]);
    expect(mergeChains([a, b], (w) => where.get(w) ?? "").map((w) => w.id)).toEqual(["a", "b"]);
  });
});

describe("GET /v1/warnings", () => {
  it("does not mark a broken feed as a fresh empty list", async () => {
    const store = new WarningStore("test", async () => Response.json({ error: "unavailable" }));
    await expect(store.refresh()).rejects.toThrow("no list");
    await expect(store.refreshGeosphere()).rejects.toThrow("no list");
    expect(
      store.at([
        [7, 51],
        [16.37, 48.21],
      ]).coverage,
    ).toEqual(["none", "none"]);
  });

  it("reports coverage for each point, even when there are no warnings", async () => {
    const store = new WarningStore("test", async () => Response.json({ features: [] }));
    const answer = async (warnings?: WarningStore, sources = "dwd,knmi") => {
      const app = createApp({ userAgent: "test", images: {}, warnings } as never);
      const res = await app.request(`/v1/warnings?points=7,51;5.1,52.09;0,0&sources=${sources}`);
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await answer()).toMatchObject({ warnings: [], coverage: ["none", "none", "none"] });
    await store.refresh();
    expect(await answer(store)).toMatchObject({
      warnings: [],
      coverage: ["covered", "none", "none"],
    });
    expect(await answer(store, "knmi")).toMatchObject({ coverage: ["none", "none", "none"] });
  });

  it("sends a client only the publishers it can credit; an app that names none gets DWD's and KNMI's", async () => {
    const warning = (id: string, source: string) => ({
      id,
      group: "WIND",
      severity: "moderate",
      headline: "",
      source,
    });
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      warnings: {
        at: () => ({
          warnings: [
            warning("a", "dwd"),
            warning("b", "knmi"),
            warning("c", "geosphere"),
            warning("d", "meteolux"),
          ],
        }),
      },
    } as never);
    const ids = async (query: string) =>
      (
        (await (await app.request(`/v1/warnings?points=14,47${query}`)).json()) as {
          warnings: { id: string }[];
        }
      ).warnings.map((w) => w.id);
    expect(await ids("")).toEqual(["a", "b"]);
    expect(await ids("&sources=dwd,knmi,geosphere,meteolux")).toEqual(["a", "b", "c", "d"]);
    expect(await ids("&sources=geosphere")).toEqual(["c"]);
  });
});
