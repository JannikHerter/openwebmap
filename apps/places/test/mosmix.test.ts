import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { regionWithMargin } from "../src/region.ts";
import { packForecast, unpackForecast } from "../src/weather/hours.ts";
import {
  daysOf,
  ForecastService,
  firstHeight,
  nearestStations,
  parseMosmix,
  skyOf,
  valhallaHeight,
} from "../src/weather/mosmix.ts";
import { unzipFirst } from "../src/zip.ts";

// a real DWD file: Köln/Bonn airport, issued 2026-11-27 09 UTC (17 kB)
const kmz = readFileSync(join(import.meta.dirname, "fixtures", "mosmix-10513.kmz"));

describe("MOSMIX", () => {
  it("reads the hourly forecast out of the KMZ", () => {
    const f = parseMosmix(unzipFirst(kmz).toString("latin1"));
    expect(f.issued).toBe("2026-11-27T09:00:00.000Z");
    expect(f.hours).toHaveLength(247);
    expect(f.hours[0]).toEqual({
      time: "2026-11-27T10:00:00.000Z",
      tempC: -1.9,
      precipMm: 0,
      sky: "cloudy",
      windKph: 9,
    });
  });

  it("keeps a forecast as a few numbers, and nothing of the file", () => {
    const f = parseMosmix(unzipFirst(kmz).toString("latin1"));
    const packed = packForecast(f);
    expect(unpackForecast(packed)).toEqual(f);
    // (a string would hold the 340 kB it was cut out of in memory)
    expect(Object.values(packed).map((v) => typeof v)).toEqual(["number", "number", "object"]);
    expect(packed.values.byteLength).toBeLessThan(2500);
    // what a publisher left out stays out
    const bare = {
      issued: "",
      hours: [
        { time: "2026-11-27T10:00:00.000Z", tempC: -12.3, sky: "fog" as const },
        { time: "2026-11-27T13:00:00.000Z", tempC: 0, sky: "thunder" as const, precipMm: 0.17 },
      ],
    };
    expect(unpackForecast(packForecast(bare))).toEqual(bare);
  });

  it("sums up days in local time", () => {
    const f = parseMosmix(unzipFirst(kmz).toString("latin1"));
    const days = daysOf(f.hours, "Europe/Berlin");
    expect(days).toHaveLength(7);
    expect(days[0]?.date).toBe("2026-11-27");
    for (const d of days) expect(d.maxC).toBeGreaterThanOrEqual(d.minC);
  });

  it("names the sky from DWD's weather codes and the clouds", () => {
    expect(skyOf(95, 100)).toBe("thunder");
    expect(skyOf(71, 100)).toBe("snow");
    expect(skyOf(63, 100)).toBe("rain");
    expect(skyOf(81, 80)).toBe("showers");
    expect(skyOf(45, 100)).toBe("fog");
    expect(skyOf(1, 10)).toBe("clear");
    expect(skyOf(2, 50)).toBe("partly");
    expect(skyOf(3, 90)).toBe("cloudy");
  });

  it("finds the nearest stations, none far away", () => {
    // Kölner Dom: the city's own station first
    const near = nearestStations(6.958, 50.941);
    expect(near[0]?.km).toBeLessThan(10);
    expect(nearestStations(-30, 40)).toEqual([]);
    // the list has no box of its own: every country we may add has its stations already
    for (const [lon, lat] of [
      [-3.7, 40.42],
      [24.94, 60.17],
      [-21.94, 64.15],
      [33.38, 35.19],
      [-16.25, 28.47],
    ] as const)
      expect(nearestStations(lon, lat).length, `${lon},${lat}`).toBeGreaterThan(0);
  });

  it("keeps the umlauts in the station names (DWD's catalogue is Latin-1)", () => {
    const rows: Array<[string, string, ...number[]]> = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "src", "weather", "mosmix-stations.json"),
        "utf8",
      ),
    );
    expect(rows.filter((r) => r[1].includes("�")).map((r) => r[1])).toEqual([]);
    expect(rows.find((r) => r[0] === "E355")?.[1]).toBe("ROTENBURG (WÜMME)");
  });

  it("knows every station's height, and keeps summits for the summits", () => {
    const list = JSON.parse(
      readFileSync(join(import.meta.dirname, "../src/weather/mosmix-stations.json"), "utf8"),
    ) as unknown[][];
    for (const s of list) expect(typeof s[4], String(s[0])).toBe("number");
    // Torfhaus (790 m) in the Harz: Brocken (1,142 m) is nearest, Schierke (609 m) is more alike
    expect(nearestStations(10.54, 51.8)[0]?.name).toBe("BROCKEN");
    expect(nearestStations(10.54, 51.8, 3, 40, undefined, 792)[0]?.name).toBe("SCHIERKE");
    // on the Brocken itself, the Brocken's station
    expect(nearestStations(10.617, 51.799, 3, 40, undefined, 1135)[0]?.name).toBe("BROCKEN");
    // a city's own station either way
    expect(nearestStations(6.958, 50.941, 3, 40, undefined, 60)[0]?.name).toBe(
      nearestStations(6.958, 50.941)[0]?.name,
    );
  });

  it("prefers a station at about the place's height over a summit nearby", () => {
    // a village at 600 m: a summit station 4 km away, one in the valley 7 km away
    const list: Array<[string, string, number, number, number]> = [
      ["1", "SUMMIT", 10.62, 51.8, 1141],
      ["2", "VALLEY", 10.71, 51.82, 590],
      ["3", "LOWLAND", 10.8, 51.85, 300],
    ];
    const at = (placeM?: number) =>
      nearestStations(10.66, 51.765, 3, 40, list, placeM).map((s) => s.name);
    expect(at()).toEqual(["SUMMIT", "VALLEY", "LOWLAND"]);
    expect(at(600)).toEqual(["VALLEY", "LOWLAND", "SUMMIT"]);
    // up on the summit itself, the summit's station
    expect(nearestStations(10.62, 51.8, 1, 40, list, 1130)[0]?.name).toBe("SUMMIT");
    // a lower place: the low station
    expect(at(240)[0]).toBe("LOWLAND");
    // up to 100 m of difference doesn't count: in flat country the nearest wins
    const flat: Array<[string, string, number, number, number]> = [
      ["4", "NEAR", 6.0, 52.0, 95],
      ["5", "FAR", 6.05, 52.0, 0],
    ];
    expect(nearestStations(6.01, 52.0, 1, 40, flat, 0)[0]?.name).toBe("NEAR");
  });

  it("reads the place's height from Valhalla, undefined without data", async () => {
    const reply = (body: unknown, status = 200) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch;
    expect(await valhallaHeight("http://v", reply({ height: [624] }))(10.66, 51.765)).toBe(624);
    expect(await valhallaHeight("http://v", reply({ height: [null] }))(-30, 40)).toBeUndefined();
    expect(await valhallaHeight("http://v", reply({}, 500))(10.66, 51.765)).toBeUndefined();
    const down = (async () => {
      throw new Error("connection refused");
    }) as typeof fetch;
    expect(await valhallaHeight("http://v", down)(10.66, 51.765)).toBeUndefined();
  });

  it("takes the first height a source knows; a failing source counts as unknown", async () => {
    const none = async () => undefined;
    const broken = async (): Promise<number | undefined> => {
      throw new Error("bad tile");
    };
    expect(await firstHeight(none, async () => 612)(10.66, 51.765)).toBe(612);
    expect(
      await firstHeight(
        async () => 640,
        async () => 612,
      )(10.66, 51.765),
    ).toBe(640);
    expect(await firstHeight(broken, async () => 612)(10.66, 51.765)).toBe(612);
    expect(await firstHeight(none, async () => Number.NaN)(10.66, 51.765)).toBeUndefined();
  });

  it("answers from the nearest station that has a forecast, from now on", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      // the nearest station has no file: the next one is used
      if (calls.length === 1) return new Response("", { status: 404 });
      return new Response(kmz);
    }) as typeof fetch;
    const heights: number[][] = [];
    const heightAt = async (lon: number, lat: number) => {
      heights.push([lon, lat]);
      return 60;
    };
    const service = new ForecastService("test", fake, heightAt);
    const now = Date.parse("2026-11-27T12:30:00Z");
    const f = await service.at(6.958, 50.941, { now });
    expect(heights).toEqual([[6.958, 50.941]]);
    expect(calls).toHaveLength(2);
    expect(f?.hours[0]?.time).toBe("2026-11-27T13:00:00.000Z");
    // the station without a file isn't asked again right away
    await service.at(6.958, 50.941, { now });
    expect(calls).toHaveLength(2);
    expect(f?.hours).toHaveLength(24);
    expect(f?.days.length).toBeGreaterThan(0);
  });

  it("asks MET Norway only far from every station, for a client that credits it", async () => {
    const now = Date.parse("2026-11-27T12:30:00Z");
    const asked: unknown[] = [];
    const metno = {
      at: async (...place: unknown[]) => {
        asked.push(place);
        return parseMosmix(unzipFirst(kmz).toString("latin1"));
      },
    };
    const none = (async () => new Response("", { status: 404 })) as typeof fetch;
    const service = new ForecastService("test", none, async () => 10, metno);
    const credit = ["dwd", "metno"];
    // the North Sea off Holland, in the region's box
    const sea = [3.6, 53.9] as const;
    expect(nearestStations(...sea)).toEqual([]);
    expect(await service.at(...sea, { now })).toBeUndefined();
    // near stations whose files are missing: DWD's business, not MET Norway's
    expect(await service.at(6.958, 50.941, { now, credit })).toBeUndefined();
    // outside our map
    expect(await service.at(regionWithMargin(5).west, 40, { now, credit })).toBeUndefined();
    expect(asked).toEqual([]);

    const f = await service.at(...sea, { now, credit });
    expect(asked).toEqual([[...sea, 10]]);
    expect(f?.source).toBe("metno");
    expect(f).not.toHaveProperty("station");
    expect(f?.hours[0]?.time).toBe("2026-11-27T13:00:00.000Z");
  });
});
