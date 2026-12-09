import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  daysOf,
  ForecastService,
  nearestStations,
  parseMosmix,
  skyOf,
  unzipFirst,
} from "../src/weather/mosmix.ts";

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

  it("sums up days in local time", () => {
    const f = parseMosmix(unzipFirst(kmz).toString("latin1"));
    const days = daysOf(f.hours);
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

  it("answers from the nearest station that has a forecast, from now on", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      // the nearest station has no file: the next one is used
      if (calls.length === 1) return new Response("", { status: 404 });
      return new Response(kmz);
    }) as typeof fetch;
    const service = new ForecastService("test", fake);
    const f = await service.at(6.958, 50.941, Date.parse("2026-11-27T12:30:00Z"));
    expect(calls).toHaveLength(2);
    expect(f?.hours[0]?.time).toBe("2026-11-27T13:00:00.000Z");
    // the station without a file isn't asked again right away
    await service.at(6.958, 50.941, Date.parse("2026-11-27T12:30:00Z"));
    expect(calls).toHaveLength(2);
    expect(f?.hours).toHaveLength(24);
    expect(f?.days.length).toBeGreaterThan(0);
  });
});
