import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IRCEL } from "../src/air/irceline.ts";
import { levelOf, type Series, SosStore } from "../src/air/sos.ts";
import {
  AirQualityStore,
  airQualityUrl,
  berlinToIso,
  parseAirQuality,
  parseStations,
} from "../src/air/uba.ts";
import { UK_AIR, ukAirTime } from "../src/air/ukair.ts";
import { createApp } from "../src/server.ts";

// trimmed from the real v4 responses (2026-11-24)
const stations = {
  data: {
    DENW212: [
      "2201",
      "DENW212",
      "Köln-Chorweiler",
      "Köln",
      "",
      "1990-01-01",
      null,
      "6.8869",
      "51.0193",
    ],
    DENW053: [
      "666",
      "DENW053",
      "Köln-Rodenkirchen",
      "Köln",
      "",
      "1988-01-01",
      null,
      "6.9810",
      "50.8889",
    ],
    DEBB003: [
      "3",
      "DEBB003",
      "Brandenburg, Gertrud-Pieter-Platz",
      "Brandenburg",
      "",
      "1991-03-01",
      "2001-06-07",
      "12.5444",
      "52.4121",
    ],
  },
};
const readings = {
  data: {
    "2201": {
      "2026-11-24 12:00:00": ["2026-11-24 13:00:00", 2, 0, [9, 30, 2, "1"]],
      "2026-11-24 13:00:00": [
        "2026-11-24 14:00:00",
        1,
        0,
        [9, 6, 1, "1"],
        [5, 11, 1, "1"],
        [3, 44, 1, "1.4"],
      ],
    },
    "666": { "2026-11-24 13:00:00": ["2026-11-24 14:00:00", 0, 0, [1, 8, 0, "0.3"]] },
  },
};

describe("UBA air quality", () => {
  it("keeps active stations only", () => {
    expect(parseStations(stations).map((s) => s.id)).toEqual(["2201", "666"]);
  });

  it("reads German time in winter and summer", () => {
    expect(berlinToIso("2026-11-24 14:00:00")).toBe("2026-11-24T13:00:00.000Z");
    expect(berlinToIso("2026-07-01 14:00:00")).toBe("2026-07-01T12:00:00.000Z");
    // the hour the clocks skip in spring: as winter time (03:30 in summer time)
    expect(berlinToIso("2027-03-28 02:30:00")).toBe("2027-03-28T01:30:00.000Z");
    // no time at all: not read as one
    expect(berlinToIso("2027-03-28 99:30:00")).toBeUndefined();
  });

  it("takes each station's latest hour with its components", () => {
    const r = parseAirQuality(readings).get("2201");
    expect(r?.index).toBe(1);
    expect(r?.components.map((c) => c.code)).toEqual(["PM2.5", "NO2", "O3"]);
  });

  it("asks for the last hours in German time", () => {
    const url = new URL(airQualityUrl(Date.parse("2026-11-24T15:30:00Z")));
    expect(url.searchParams.get("date_to")).toBe("2026-11-24");
    expect(url.searchParams.get("time_to")).toBe("16");
    expect(url.searchParams.get("time_from")).toBe("12");
  });

  it("answers with the nearest station within 15 km, if its reading is recent", async () => {
    const now = Date.parse("2026-11-24T14:00:00Z");
    const store = new AirQualityStore(
      "test",
      async (url) => (url.includes("/stations/") ? stations : readings),
      () => now,
    );
    await store.refresh();
    const nearChorweiler = store.at(6.89, 51.01);
    expect(nearChorweiler?.station).toBe("Köln-Chorweiler");
    expect(nearChorweiler?.distanceM).toBeLessThan(2000);
    expect(store.at(13.4, 52.5)).toBeUndefined(); // Berlin: no station in the fixture
    const later = new AirQualityStore(
      "test",
      async (url) => (url.includes("/stations/") ? stations : readings),
      () => now + 6 * 3600_000,
    );
    await later.refresh();
    expect(later.at(6.89, 51.01)).toBeUndefined();
  });
});

describe("UBA stations for the map layer", () => {
  it("lists every station with a recent reading, ids prefixed with the source", async () => {
    const now = Date.parse("2026-11-24T14:00:00Z");
    const fetchJson = async (url: string) => (url.includes("/stations/") ? stations : readings);
    const store = new AirQualityStore("test", fetchJson, () => now);
    await store.refresh();
    const list = store.recent();
    expect(list.map((s) => s.id).sort()).toEqual(["uba:2201", "uba:666"]);
    expect(list.find((s) => s.id === "uba:2201")).toMatchObject({
      name: "Köln-Chorweiler",
      index: 1,
      source: "Umweltbundesamt",
      license: "dl-de/by-2-0",
    });
    const later = new AirQualityStore("test", fetchJson, () => now + 6 * 3600_000);
    await later.refresh();
    expect(later.recent()).toEqual([]);
  });
});

describe("IRCEL-CELINE (Belgium)", () => {
  const no2 = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures/irceline-no2.json"), "utf8"),
  );
  const now = 1795611600000 + 30 * 60_000;

  it("maps values to the five UBA levels, whole µg/m³ as UBA does", () => {
    expect(levelOf("NO2", 10.4)).toBe(0);
    expect(levelOf("NO2", 30)).toBe(1);
    expect(levelOf("NO2", 30.5)).toBe(2);
    expect(levelOf("O3", 145)).toBe(3);
    expect(levelOf("O3", 250)).toBe(4);
    expect(levelOf("PM2.5", 22)).toBe(2);
    expect(levelOf("PM10", 9)).toBe(0);
    expect(levelOf("XX", 1)).toBeUndefined();
  });

  it("keeps the latest value per station and the worst level as the index", async () => {
    const pm10 = [
      {
        ...no2[0],
        lastValue: { timestamp: 1795611600000, value: 60 },
      },
    ];
    const store = new SosStore(
      IRCEL,
      "test",
      async (url) =>
        url.includes("phenomenon=8&") ? no2 : url.includes("phenomenon=5&") ? pm10 : [],
      () => now,
    );
    await store.refresh();
    const mechelen = store.at(4.4833, 51.0204);
    expect(mechelen).toMatchObject({
      station: "Mechelen (Hendrik Speecqvest)",
      source: "IRCEL-CELINE",
      license: "CC BY 4.0",
      // NO2 24 → good (1), PM10 60 → poor (3)
      index: 3,
    });
    expect(mechelen?.components.map((c) => c.code).sort()).toEqual(["NO2", "PM10"]);
    // nothing within 15 km of Ostend
    expect(store.at(2.92, 51.23)).toBeUndefined();
  });

  it("lists recent stations for the map layer", async () => {
    const store = new SosStore(
      IRCEL,
      "test",
      async (url) => (url.includes("phenomenon=8&") ? no2 : []),
      () => now,
    );
    await store.refresh();
    const mechelen = store.recent().find((s) => s.name === "Mechelen (Hendrik Speecqvest)");
    expect(mechelen).toMatchObject({ source: "IRCEL-CELINE", license: "CC BY 4.0", index: 1 });
    expect(mechelen?.id).toMatch(/^ircel:/);
    const stale = new SosStore(
      IRCEL,
      "test",
      async () => no2,
      () => now + 5 * 3600_000,
    );
    await stale.refresh();
    expect(stale.recent()).toEqual([]);
  });

  it("drops readings older than four hours", async () => {
    const store = new SosStore(
      IRCEL,
      "test",
      async () => no2,
      () => now + 5 * 3600_000,
    );
    await store.refresh();
    expect(store.at(4.4833, 51.0204)).toBeUndefined();
  });
});

describe("UK-AIR", () => {
  // the real answers of 2026-12-25, four of ~190 stations and fewer fields
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures/uk-air.json"), "utf8"),
  );
  const now = Date.parse("2026-12-25T13:30:00Z");
  const storeAt = async (time: number, answers = fixture) => {
    const store = new SosStore(
      UK_AIR,
      "test",
      async (url) => answers[new URL(url).searchParams.get("phenomenon") ?? ""],
      () => time,
    );
    await store.refresh();
    return store;
  };

  it("joins the pollutants of a station, judged by UBA's levels", async () => {
    const store = await storeAt(now);
    expect(store.at(-5.93, 54.6)).toEqual({
      index: 1, // O3 60
      measuredAt: "2026-12-25T12:00:00.000Z",
      station: "Belfast Centre",
      distanceM: 85,
      components: [
        { code: "NO2", value: 5.4, unit: "µg/m³" },
        { code: "O3", value: 60.1, unit: "µg/m³" },
        { code: "PM10", value: 1.6, unit: "µg/m³" },
        { code: "PM2.5", value: 0.9, unit: "µg/m³" },
      ],
      source: "© Crown 2026 copyright Defra via uk-air.defra.gov.uk",
      license: "OGL 3.0",
    });
  });

  it("leaves out stations without a value (−99), a name or a position", async () => {
    const stations = (await storeAt(now)).recent();
    expect(stations.map((s) => s.id).sort()).toEqual([
      "uk-air:Belfast Centre",
      "uk-air:Brighton Preston Park",
      "uk-air:Liverpool Speke",
    ]);
  });

  it("takes a series' missing position from another pollutant, also from one without a value", async () => {
    const isBrighton = (s: Series) =>
      s.parameters?.procedure?.label?.includes("Brighton Preston Park");
    // its PM2.5 has a name but no position; the NO2 sensor fails
    const answers = {
      "8": fixture["8"].filter(isBrighton).map((s: Series) => ({
        ...s,
        lastValue: { ...s.lastValue, value: -99 },
      })),
      "6001": fixture["6001"].filter(isBrighton),
    };
    const [brighton] = (await storeAt(now, answers)).recent();
    expect(brighton?.components.map((c) => c.code)).toEqual(["PM2.5"]);
    expect(brighton?.lat).toBeCloseTo(50.84, 2);
  });

  it("puts the hour right that every timestamp is early in summer time", async () => {
    const at = (t: string, seen = "2026-12-31T00:00:00Z") =>
      new Date(ukAirTime(Date.parse(t), Date.parse(seen))).toISOString();
    expect(at("2026-12-25T12:00:00Z")).toBe("2026-12-25T12:00:00.000Z");
    expect(at("2026-07-14T12:00:00Z")).toBe("2026-07-14T13:00:00.000Z");
    // the clocks go forward on 29 March and back on 25 October, both at 01:00 GMT
    expect(at("2026-03-29T00:00:00Z")).toBe("2026-03-29T00:00:00.000Z");
    expect(at("2026-03-29T02:00:00Z")).toBe("2026-03-29T03:00:00.000Z");
    expect(at("2026-10-24T23:00:00Z")).toBe("2026-10-25T00:00:00.000Z");
    expect(at("2026-10-25T01:00:00Z")).toBe("2026-10-25T01:00:00.000Z");
    // never a measurement of the future, should the service be repaired
    expect(at("2026-07-14T12:00:00Z", "2026-07-14T12:35:00Z")).toBe("2026-07-14T12:00:00.000Z");

    // a reading's age counts from the right time
    const july = Date.parse("2026-07-14T12:00:00Z");
    const summer = Object.fromEntries(
      Object.entries(fixture as Record<string, object[]>).map(([id, series]) => [
        id,
        series.map((s) => ({ ...s, lastValue: { timestamp: july, value: 20 } })),
      ]),
    );
    const store = await storeAt(july + 4.5 * 3600_000, summer);
    expect(store.at(-5.93, 54.6)?.measuredAt).toBe("2026-07-14T13:00:00.000Z");
  });
});

describe("GET /v1/air/stations", () => {
  it("joins the stations of the networks a client credits, cacheable for ten minutes", async () => {
    const station = (id: string, source: string) => ({
      id,
      name: id,
      lon: 6,
      lat: 50,
      index: 1,
      measuredAt: "2026-11-24T13:00:00.000Z",
      components: [],
      source,
      license: "x",
    });
    const british = { index: 1, station: "Belfast Centre", distanceM: 5 };
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      air: [
        { id: "uba", at: () => undefined, recent: () => [station("uba:1", "Umweltbundesamt")] },
        { id: "ircel", at: () => undefined, recent: () => [station("ircel:2", "IRCEL-CELINE")] },
        { id: "uk-air", at: () => british, recent: () => [station("uk-air:3", "Defra")] },
      ],
    } as never);
    const res = await app.request("/v1/air/stations");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    const body = (await res.json()) as { stations: { id: string }[] };
    // an app that names no sources credits every station it doesn't know to the UBA
    expect(body.stations.map((s) => s.id)).toEqual(["uba:1", "ircel:2"]);
    const named = await app.request("/v1/air/stations?sources=uba,uk-air");
    const { stations } = (await named.json()) as { stations: { id: string }[] };
    expect(stations.map((s) => s.id)).toEqual(["uba:1", "uk-air:3"]);
    // the place card's nearest station likewise
    const near = async (query: string) =>
      (await app.request(`/v1/air?lat=54.6&lon=-5.93${query}`)).json();
    expect(await near("")).toEqual({});
    expect(await near("&sources=uba,ircel,uk-air")).toEqual({ air: british });
  });
});
