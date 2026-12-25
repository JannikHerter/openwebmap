import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTidePlace, type TidesResponse } from "@openwebmap/shared/tides";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server.ts";
import {
  kartverketUrl,
  parseKartverket,
  parseKartverketStations,
} from "../src/tides/kartverket.ts";
import {
  rangeOf,
  shiftMin,
  stationFor,
  type TideMoment,
  type TideStation,
  withReach,
} from "../src/tides/near.ts";
import { onTheSea } from "../src/tides/sea.ts";
import {
  parseBsh,
  parseDmi,
  parseMarineInstitute,
  parseRws,
  parseRwsLocations,
} from "../src/tides/stations.ts";
import { nextEvents, TideStore } from "../src/tides/store.ts";
import { tile } from "./mvt-writer.ts";

// the publishers' real answers of 2026-12-25, with fewer stations and events
const file = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", "tides", name), "utf8");
const json = (name: string) => JSON.parse(file(name)) as unknown;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-25T12:00:00Z");
const at = (events: readonly TideMoment[], n = 2) =>
  events.slice(0, n).map(([t, high, cm]) => [new Date(t).toISOString(), high, cm]);

describe("the publishers' formats", () => {
  it("reads Germany's, with the heights above chart datum instead of the gauge's zero", () => {
    const stations = parseBsh(json("bsh.json"));
    expect(stations.map((s) => s.name).sort()).toEqual([
      "Munkmarsch, Sylt",
      "Norderney, Riffgat",
      "Westerland, Sylt",
    ]);
    const raw = (json("bsh.json") as { features: Array<{ properties: BshProperties }> }).features
      .map((f) => f.properties)
      .find((p) => p.gauge_label === "Norderney, Riffgat") as BshProperties;
    const norderney = stations.find((s) => s.name === "Norderney, Riffgat") as TideStation;
    const [first] = raw.high_water_low_water;
    expect(norderney.events[0]).toEqual([
      // "2026-12-25 11:04:00+01:00": an hour earlier in UTC
      Date.parse(`${first?.event_timestamp.slice(0, 19).replace(" ", "T")}Z`) - HOUR,
      first?.event === "HW",
      Number(first?.tidal_prediction_value) - raw.chartdatum_relative_to_gaugezero,
    ]);
    // never the forecast with the wind in it
    expect(norderney.events[0]?.[2]).not.toBe(
      Number(first?.forecast_value) - raw.chartdatum_relative_to_gaugezero,
    );
  });

  it("gives no height where Germany's chart datum is missing", () => {
    const answer = json("bsh.json") as { features: Array<{ properties: Partial<BshProperties> }> };
    for (const f of answer.features) delete f.properties.chartdatum_relative_to_gaugezero;
    const [station] = parseBsh(answer);
    expect(station?.events.length).toBeGreaterThan(5);
    expect(station?.events.every(([, , cm]) => cm === null)).toBe(true);
  });

  it("reads the Dutch catalogue's locations with computed highs and lows, and their series", () => {
    const locations = parseRwsLocations(json("rws-catalogue.json"));
    expect(locations).toEqual([
      { code: "denhelder.marsdiep", name: "Den Helder, Marsdiep", lon: 4.74499, lat: 52.964359 },
    ]);
    const station = parseRws(locations[0] as (typeof locations)[0], json("rws-extremes.json"));
    expect(at(station.events, 3)).toEqual([
      ["2026-12-25T01:27:00.000Z", false, -83],
      ["2026-12-25T07:47:00.000Z", true, 61],
      ["2026-12-25T13:41:00.000Z", false, -76],
    ]);
  });

  it("reads Ireland's table", () => {
    const stations = parseMarineInstitute(json("marine-institute.json"));
    expect(stations.map((s) => s.name)).toContain("Dublin Port");
    const aranmore = stations.find((s) => s.name === "Aranmore");
    expect(aranmore).toMatchObject({ lon: -8.49562, lat: 54.9896 });
    expect(aranmore?.events[0]).toEqual([Date.parse("2026-12-25T06:20:00Z"), true, 201.7]);
  });

  it("reads Denmark's, with the heights above the lowest tide", () => {
    const stations = parseDmi(json("dmi-stations.json"), json("dmi-minimum-maximum.json"));
    expect(stations.map((s) => s.name)).toEqual(["Aabenraa", "Esbjerg Havn", "Klaksvík"]);
    const raw = json("dmi-minimum-maximum.json") as {
      features: Array<{ properties: { stationId: string; value: number } }>;
    };
    const first = raw.features.find((f) => f.properties.stationId === "25149");
    const esbjerg = stations[1] as TideStation;
    expect(esbjerg.events[0]?.[2]).toBeCloseTo((first?.properties.value ?? 0) + 120.8, 6);
    // a real tide in Esbjerg, nearly none in the Baltic
    expect(rangeOf(esbjerg.events)).toBeGreaterThan(100);
    expect(rangeOf((stations[0] as TideStation).events)).toBeLessThan(30);
  });

  it("reads Norway's answer for a place, and which station it is made from", () => {
    const bergen = parseKartverket(file("kartverket-bergen.xml"));
    expect(bergen).toMatchObject({ station: "Bergen", code: "BGO", adjusted: false });
    expect(at(bergen?.events ?? [])).toEqual([
      ["2026-12-25T04:14:00.000Z", false, 42],
      ["2026-12-25T10:34:00.000Z", true, 169.6],
    ]);
    expect(parseKartverket(file("kartverket-adjusted.xml"))).toMatchObject({
      station: "Kabelvåg",
      adjusted: true,
    });
    expect(parseKartverketStations(file("kartverket-stations.xml")).get("BGO")).toEqual([
      5.320487, 60.398046,
    ]);
  });

  it("knows nothing where Norway's publisher doesn't, or isn't sure", () => {
    expect(parseKartverket(file("kartverket-inland.xml"))).toBeUndefined();
    const bergen = file("kartverket-bergen.xml");
    expect(parseKartverket(bergen.replace('qualityFlag="1"', 'qualityFlag="0"'))).toBeUndefined();
    // heights from another zero than asked for
    expect(parseKartverket(bergen.replace(">CD<", ">NN2000<"))).toBeUndefined();
    expect(() => parseKartverket("<html>busy</html>")).toThrow();
  });

  it("asks Norway in UTC, for a point to 100 m", () => {
    const url = new URL(kartverketUrl(5.32219, 60.39748, NOW));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      lon: "5.322",
      lat: "60.397",
      tzone: "0",
      dst: "0",
      refcode: "cd",
      fromtime: "2026-12-24T00:00",
    });
  });

  it("takes anything else for an answer without stations", () => {
    for (const odd of [null, {}, [], "x", { features: [{}] }, { features: "x", table: {} }]) {
      expect(parseBsh(odd)).toEqual([]);
      expect(parseRwsLocations(odd)).toEqual([]);
      expect(parseMarineInstitute(odd)).toEqual([]);
      expect(parseDmi(odd, odd)).toEqual([]);
    }
  });
});

interface BshProperties {
  gauge_label: string;
  chartdatum_relative_to_gaugezero: number;
  high_water_low_water: Array<{
    event_timestamp: string;
    event: string;
    tidal_prediction_value: string;
    forecast_value: number;
  }>;
}

/** Highs and lows by turns every 6 h 12 min, `late` minutes after the others', `range` cm apart. */
function tide(late = 0, range = 300, from = NOW - DAY, events = 40): TideMoment[] {
  return Array.from({ length: events }, (_, i) => [
    from + late * MINUTE + i * (6 * HOUR + 12 * MINUTE),
    i % 2 === 0,
    i % 2 === 0 ? range : 0,
  ]);
}
/** On a coast along 54° N, `km` to the east. */
const gauge = (name: string, km: number, events: TideMoment[]): TideStation => ({
  id: name,
  name,
  lon: 7 + km / 65.36,
  lat: 54,
  events,
});
const nameAt = (stations: TideStation[], km: number) =>
  stationFor(withReach(stations), 7 + km / 65.36, 54)?.station.name;

describe("which station a place may show", () => {
  it("compares highs with highs and lows with lows, and takes the worse of the two", () => {
    const a = gauge("a", 0, tide());
    expect(shiftMin(a, gauge("b", 5, tide(20)))).toBe(20);
    expect(shiftMin(a, gauge("b", 5, tide(-20)))).toBe(20);
    const lateLows = tide().map(
      ([t, high, cm]): TideMoment => [high ? t : t + 45 * MINUTE, high, cm],
    );
    expect(shiftMin(a, gauge("b", 5, lateLows))).toBe(45);
    // nothing in common to compare
    expect(shiftMin(a, gauge("b", 5, tide(0, 300, NOW + 90 * DAY)))).toBeUndefined();
  });

  it("reaches far along a coast whose stations agree, and hardly where they don't", () => {
    // 5 minutes in 20 km: up to 10 km
    const even = [gauge("west", 0, tide()), gauge("east", 20, tide(5))];
    expect(nameAt(even, 9)).toBe("west");
    expect(nameAt(even, 11)).toBe("east");
    expect(nameAt(even, 31)).toBeUndefined();
    // two hours in 6 km, as across Sylt: a few hundred metres
    const island = [gauge("beach", 0, tide()), gauge("wadden", 6, tide(120))];
    expect(nameAt(island, 0.5)).toBe("beach");
    expect(nameAt(island, 1)).toBeUndefined();
    expect(nameAt(island, 5)).toBeUndefined();
  });

  it("gives a station without neighbours 5 km", () => {
    const alone = [gauge("alone", 0, tide()), gauge("far", 60, tide(90))];
    expect(nameAt(alone, 4.5)).toBe("alone");
    expect(nameAt(alone, 5.5)).toBeUndefined();
  });

  it("reaches no further than before while a neighbour can't be compared", () => {
    const [inside, outside] = [gauge("in", 0, tide()), gauge("out", 5, tide(88))];
    const { reachM } = withReach([inside, outside])[0] as { reachM: number };
    expect(reachM).toBeLessThan(1000);
    // its predictions ended weeks ago
    const old = { ...outside, events: tide(88, 300, NOW - 60 * DAY) };
    expect(withReach([{ ...inside, reachM }, old])[0]?.reachM).toBe(reachM);
  });

  it("shows no tide of less than a metre, nor the next station's instead", () => {
    const weak = [gauge("weak", 0, tide(0, 60)), gauge("strong", 3, tide(0))];
    expect(nameAt(weak, 0.5)).toBeUndefined();
    expect(nameAt(weak, 2.5)).toBe("strong");
  });
});

describe("a place on the sea", () => {
  // Büsum's zoom 13 tile is about 2900 m wide: 4096 units, 0.7 m each
  const n = 2 ** 13;
  const [lon, lat] = [8.8, 54.1];
  const x = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n;
  const width = (40_075_017 * Math.cos(rad)) / n;
  /** A strip of water to the east of the place, from `from` to `to` metres away. */
  const strip = (kind: string, from: number, to: number) => (tx: number) => {
    const units = (m: number) => Math.round((x + m / width - tx) * 4096);
    const [w, e] = [units(from), units(to)];
    return {
      type: 3 as const,
      props: { kind },
      parts: [
        [
          [w, -64],
          [e, -64],
          [e, 4160],
          [w, 4160],
        ] as Array<[number, number]>,
      ],
    };
  };
  const map =
    (...water: Array<ReturnType<typeof strip>>) =>
    async (_z: number, tx: number, ty: number) =>
      ty === Math.floor(y) ? tile({ water: water.map((w) => w(tx)) }) : undefined;

  it("is within 300 m of it", async () => {
    expect(await onTheSea(map(strip("ocean", 100, 900)), lon, lat)).toBe(true);
    expect(await onTheSea(map(strip("ocean", -50, 900)), lon, lat)).toBe(true);
    expect(await onTheSea(map(strip("ocean", 400, 900)), lon, lat)).toBe(false);
    expect(await onTheSea(map(), lon, lat)).toBe(false);
  });

  it("isn't when a lake is nearer, as behind a dyke", async () => {
    const sea = strip("ocean", 200, 900);
    expect(await onTheSea(map(strip("lake", 20, 150), sea), lon, lat)).toBe(false);
    expect(await onTheSea(map(sea, strip("lake", 950, 990)), lon, lat)).toBe(true);
  });
});

describe("the next highs and lows", () => {
  it("are those of three days, from now on", () => {
    const events = nextEvents(tide(), NOW) ?? [];
    expect(Date.parse(events[0]?.time ?? "")).toBeGreaterThanOrEqual(NOW);
    expect(Date.parse(events.at(-1)?.time ?? "")).toBeLessThanOrEqual(NOW + 3 * DAY);
    expect(events).toHaveLength(12);
    expect(events[0]).toEqual({ time: "2026-12-25T12:48:00.000Z", high: true, heightM: 3 });
  });

  it("stop at a gap, and at a low that is missing between two highs", () => {
    const gap = tide().filter((_, i) => i < 9 || i > 12);
    expect(nextEvents(gap, NOW)).toHaveLength(5);
    // a gauge that falls dry has highs only: nothing
    expect(
      nextEvents(
        tide().filter(([, high]) => high),
        NOW,
      ),
    ).toBeUndefined();
  });

  it("are nothing when the very next one is missing", () => {
    // the low at 19:00 after the high at 12:48
    const events = tide().filter((_, i) => i !== 5);
    const at = Date.parse("2026-12-25T18:00:00Z");
    expect(nextEvents(tide(), at)?.[0]).toMatchObject({ high: false });
    expect(nextEvents(events, at)).toBeUndefined();
    // nor can it be told without the one before
    expect(nextEvents(tide().slice(5), at)).toBeUndefined();
  });

  it("are nothing when the prediction is about to end, is over or hasn't begun", () => {
    expect(nextEvents(tide(0, 300, NOW - DAY, 7), NOW)).toBeUndefined();
    expect(nextEvents(tide(0, 300, NOW - 30 * DAY), NOW)).toBeUndefined();
    expect(nextEvents(tide(0, 300, NOW + 2 * DAY), NOW)).toBeUndefined();
    expect(nextEvents([], NOW)).toBeUndefined();
  });

  it("leave a height out that the publisher doesn't give", () => {
    const events = tide().map(([t, high]): TideMoment => [t, high, null]);
    expect(nextEvents(events, NOW)?.[0]).toEqual({
      time: "2026-12-25T12:48:00.000Z",
      high: true,
    });
  });
});

describe("the service", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true });
    dir = undefined;
  });

  const table = (events: TideMoment[], stations = ["Galway_Port"]) => ({
    table: {
      columnNames: [
        "stationID",
        "longitude",
        "latitude",
        "time",
        "tide_time_category",
        "Water_Level_ODMalin",
      ],
      rows: stations.flatMap((id) =>
        events.map(([t, high, cm]) => [
          id,
          -9.048,
          53.269,
          new Date(t).toISOString(),
          high ? "HIGH" : "LOW",
          (cm ?? 0) / 100,
        ]),
      ),
    },
  });

  function setup(countries: string[], answer: (url: string) => unknown) {
    const asked: string[] = [];
    const clock = { now: NOW };
    const options = {
      userAgent: "test",
      countries: () => countries,
      onSea: vi.fn(async () => true),
      now: () => clock.now,
      fetch: (async (url: string) => {
        asked.push(url);
        const body = answer(url);
        if (body === undefined) return new Response("busy", { status: 503 });
        return new Response(typeof body === "string" ? body : JSON.stringify(body));
      }) as typeof fetch,
    };
    return { asked, clock, options, store: new TideStore(options) };
  }

  it("shows a station's tide near it, with its name, distance, datum and publisher", async () => {
    const { store, options } = setup(["ie"], () => table(tide()));
    await store.refresh();
    expect(await store.at(-9.05, 53.27)).toMatchObject({
      station: "Galway Port",
      distanceM: 173,
      datum: "OD Malin",
      source: "Marine Institute (CC BY 4.0)",
      events: expect.arrayContaining([
        { time: "2026-12-25T12:48:00.000Z", high: true, heightM: 3 },
      ]),
    });
    expect(await store.at(-9.05, 53.4)).toBeUndefined();
    options.onSea.mockResolvedValue(false);
    expect(await store.at(-9.05, 53.27)).toBeUndefined();
  });

  it("asks only publishers of countries it serves, once a week", async () => {
    const { store, asked, clock } = setup(["ie", "at"], () => table(tide()));
    await store.refresh();
    clock.now += 6 * DAY;
    await store.refresh();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("erddap.marine.ie");
    expect(store.feeds().map((f) => f.status.id)).toEqual(["tides-ie"]);
    clock.now += 2 * DAY;
    await store.refresh();
    expect(asked).toHaveLength(2);
  });

  it("keeps what it has when a publisher fails, and drops it after two weeks", async () => {
    let answer: unknown = table(tide(0, 300, NOW - DAY, 200), ["A", "B", "C", "D"]);
    const { store, clock, asked } = setup(["ie"], () => answer);
    await store.refresh();
    clock.now += 8 * DAY;
    // half of the stations gone: not believed
    answer = table(tide(0, 300, NOW - DAY, 200), ["A"]);
    await store.refresh();
    expect(store.feeds()[0]?.status.lastError).toContain("1 stations, 4 before");
    answer = undefined;
    // a failure isn't asked about again at once
    await store.refresh();
    expect(asked).toHaveLength(2);
    clock.now += 2 * HOUR;
    await store.refresh();
    expect(asked).toHaveLength(3);
    expect(await store.at(-9.05, 53.27)).toBeDefined();
    clock.now += 7 * DAY;
    expect(await store.at(-9.05, 53.27)).toBeUndefined();
  });

  it("remembers the last tide when a new answer starts with the next one", async () => {
    let events = tide(0, 300, NOW - DAY, 120);
    const { store, clock } = setup(["ie"], () => table(events));
    await store.refresh();
    clock.now += 8 * DAY;
    events = events.filter(([t]) => t >= clock.now);
    await store.refresh();
    const next = (await store.at(-9.05, 53.27))?.events[0];
    expect(Date.parse(next?.time ?? "")).toBe(events[0]?.[0]);
    // the next one is missing: two highs or two lows in a row
    clock.now += 8 * DAY;
    events = tide(0, 300, NOW - DAY, 120)
      .filter(([t]) => t >= clock.now)
      .slice(1);
    await store.refresh();
    expect(await store.at(-9.05, 53.27)).toBeUndefined();
  });

  it("shows nothing near a station that is missing now, nor its neighbour's tide instead", async () => {
    dir = mkdtempSync(join(tmpdir(), "tides-"));
    // two sides of a lock: 600 m and 88 minutes apart, and one down the coast
    const at = (id: string, km: number, late: number) =>
      table(tide(late, 300, NOW - DAY, 200), [id]).table.rows.map((r) => [
        r[0],
        -9.048 + km / 66.6,
        ...r.slice(2),
      ]);
    const [inside, outside, far] = [at("IN", 0, 88), at("OUT", 0.6, 0), at("FAR", 20, 90)];
    const answer = table([]);
    answer.table.rows = [...inside, ...outside, ...far] as never;
    const { options, clock } = setup(["ie"], () => answer);
    const kept = { ...options, file: join(dir, "tides.json") };
    await new TideStore(kept).refresh();
    const place = async (km: number) => {
      const store = new TideStore(kept);
      store.start(() => {});
      await vi.waitFor(() => expect(store.feeds()[0]?.status.itemCount).toBe(items));
      return (await store.at(-9.048 + km / 66.6, 53.269))?.station;
    };
    let items = 3;
    expect([await place(0.1), await place(0.6), await place(1.2)]).toEqual([
      "IN",
      "OUT",
      undefined,
    ]);
    answer.table.rows = [...inside, ...far] as never;
    clock.now += 8 * DAY;
    items = 2;
    // the inner side keeps its short reach, although the outer one can't be compared any more
    expect([await place(0.1), await place(0.6), await place(-2)]).toEqual([
      "IN",
      undefined,
      undefined,
    ]);
    answer.table.rows = [...inside, ...outside, ...far] as never;
    clock.now += 8 * DAY;
    items = 3;
    expect(await place(0.6)).toBe("OUT");
  });

  it("has its predictions again after a restart, without asking", async () => {
    dir = mkdtempSync(join(tmpdir(), "tides-"));
    const { options, store, asked } = setup(["ie"], () => table(tide()));
    const kept = { ...options, file: join(dir, "tides.json") };
    await new TideStore(kept).refresh();
    expect(asked).toHaveLength(1);
    const again = new TideStore(kept);
    again.start(() => {});
    expect(await again.at(-9.05, 53.27)).toBeDefined();
    expect(asked).toHaveLength(1);
    // a broken file is as good as none
    writeFileSync(kept.file, "{");
    const broken = new TideStore(kept);
    broken.start(() => {});
    await vi.waitFor(async () => expect(await broken.at(-9.05, 53.27)).toBeDefined());
    expect(asked).toHaveLength(2);
    expect(await store.at(-9.05, 53.27)).toBeUndefined();
  });

  const norway = (xml: string) => (url: string) =>
    url.includes("stationlist") ? file("kartverket-stations.xml") : xml;

  it("asks Norway's publisher for the place itself, once per place", async () => {
    const xml = file("kartverket-bergen.xml");
    const { store, asked, clock } = setup(["no"], norway(xml));
    clock.now = Date.parse("2026-12-25T05:00:00Z");
    expect(await store.at(5.3221, 60.3971)).toMatchObject({
      station: "Bergen",
      distanceM: 138,
      datum: "CD",
      source: "Kartverket (CC BY 4.0)",
    });
    await store.at(5.3222, 60.3972);
    expect(asked).toHaveLength(2);
    // Denmark's coast isn't Norway's to answer, nor is Sweden's
    expect(await store.at(8.38, 55.44)).toBeUndefined();
    expect(await store.at(11.24, 58.3)).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  it("asks Norway again after a failure, and does without the station's distance", async () => {
    let fails = true;
    const { store, clock } = setup(["no"], (url) =>
      fails || url.includes("stationlist") ? undefined : file("kartverket-adjusted.xml"),
    );
    clock.now = Date.parse("2026-12-25T05:00:00Z");
    await expect(store.at(13.58, 68.27)).rejects.toThrow("503");
    fails = false;
    // the fixture has three events: too few to show
    expect(await store.at(13.58, 68.27)).toBeUndefined();
  });

  it("answers /v1/tides, with nothing where there is none and an error for a failure", async () => {
    const { store } = setup(["ie"], () => table(tide()));
    await store.refresh();
    const at = vi.fn(store.at.bind(store));
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      tides: { at },
    } as never);
    const res = await app.request("/v1/tides?lat=53.27&lon=-9.05");
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    expect(((await res.json()) as TidesResponse).tides?.station).toBe("Galway Port");
    expect(await (await app.request("/v1/tides?lat=48&lon=11")).json()).toEqual({});
    expect((await app.request("/v1/tides?lat=99&lon=11")).status).toBe(400);
    expect((await app.request("/v1/tides?lat=48")).status).toBe(400);
    at.mockRejectedValue(new Error("busy"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await app.request("/v1/tides?lat=60.4&lon=5.3")).status).toBe(502);
    warn.mockRestore();
  });
});

it("asks for the tide at beaches, harbours and piers only", () => {
  for (const c of ["natural=beach", "leisure=marina", "amenity=ferry_terminal", "man_made=pier"])
    expect(isTidePlace(c), c).toBe(true);
  for (const c of ["amenity=cafe", "natural=beachfront", "place=town", undefined])
    expect(isTidePlace(c), c).toBe(false);
});
