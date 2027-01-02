import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AirQualityStore,
  airQualityUrl,
  berlinToIso,
  parseAirQuality,
  parseStations,
} from "../src/air/uba.ts";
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

  it("maps values to the five UBA levels", async () => {
    const { levelOf } = await import("../src/air/hourly.ts");
    expect(levelOf("NO2", 10.4)).toBe(0);
    expect(levelOf("NO2", 10.5)).toBe(1);
    expect(levelOf("NO2", 31)).toBe(2);
    expect(levelOf("PM10", 55)).toBe(3);
    expect(levelOf("O3", 73)).toBe(2);
    expect(levelOf("O3", 250)).toBe(4);
    expect(levelOf("PM2.5", 22)).toBe(2);
    expect(levelOf("XX", 1)).toBeUndefined();
  });

  it("keeps the latest value per station and the worst level as the index", async () => {
    const { IrcelStore } = await import("../src/air/irceline.ts");
    const pm10 = [
      {
        ...no2[0],
        lastValue: { timestamp: 1795611600000, value: 60 },
      },
    ];
    const store = new IrcelStore(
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
    const { IrcelStore } = await import("../src/air/irceline.ts");
    const store = new IrcelStore(
      "test",
      async (url) => (url.includes("phenomenon=8&") ? no2 : []),
      () => now,
    );
    await store.refresh();
    const mechelen = store.recent().find((s) => s.name === "Mechelen (Hendrik Speecqvest)");
    expect(mechelen).toMatchObject({ source: "IRCEL-CELINE", license: "CC BY 4.0", index: 1 });
    expect(mechelen?.id).toMatch(/^ircel:/);
    const stale = new IrcelStore(
      "test",
      async () => no2,
      () => now + 5 * 3600_000,
    );
    await stale.refresh();
    expect(stale.recent()).toEqual([]);
  });

  it("drops readings older than four hours", async () => {
    const { IrcelStore } = await import("../src/air/irceline.ts");
    const store = new IrcelStore(
      "test",
      async () => no2,
      () => now + 5 * 3600_000,
    );
    await store.refresh();
    expect(store.at(4.4833, 51.0204)).toBeUndefined();
  });
});

describe("GET /v1/air/stations", () => {
  it("joins the stations of every country, cacheable for ten minutes", async () => {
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
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      air: [
        { at: () => undefined, recent: () => [station("uba:1", "Umweltbundesamt")] },
        { at: () => undefined, recent: () => [station("ircel:2", "IRCEL-CELINE")] },
      ],
    } as never);
    const res = await app.request("/v1/air/stations");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    const body = (await res.json()) as { stations: { id: string }[] };
    expect(body.stations.map((s) => s.id)).toEqual(["uba:1", "ircel:2"]);
  });
});
