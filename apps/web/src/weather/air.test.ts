import type { AirStation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { airState, newestReading, stationsToGeoJson } from "./air.ts";

const station = (
  id: string,
  index: number,
  measuredAt = "2026-12-06T09:00:00.000Z",
): AirStation => ({
  id,
  name: id,
  lon: 6.9,
  lat: 50.9,
  index,
  measuredAt,
  components: [{ code: "NO2", value: 21, unit: "µg/m³" }],
  source: "Umweltbundesamt",
  license: "dl-de/by-2-0",
});

describe("air quality layer", () => {
  it("draws the worst stations on top and drops unknown levels", () => {
    const fc = stationsToGeoJson([
      station("a", 3),
      station("b", 0),
      station("c", 7),
      station("d", 1),
    ]);
    expect(fc.features.map((f) => f.id)).toEqual(["b", "d", "a"]);
    expect(fc.features[0]?.geometry.coordinates).toEqual([6.9, 50.9]);
  });

  it("keeps the whole station for the popup", () => {
    const [f] = stationsToGeoJson([station("uba:1", 2)]).features;
    expect(JSON.parse(String(f?.properties?.station))).toMatchObject({ id: "uba:1", index: 2 });
  });

  it("marks readings older than two hours", () => {
    const now = Date.parse("2026-12-06T11:30:00.000Z");
    const fc = stationsToGeoJson(
      [
        station("fresh", 0, "2026-12-06T10:00:00.000Z"),
        station("old", 1, "2026-12-06T09:00:00.000Z"),
      ],
      now,
    );
    expect(fc.features.map((f) => [f.id, f.properties?.old])).toEqual([
      ["fresh", false],
      ["old", true],
    ]);
  });

  it("tells an empty view from one without a network of stations, and old readings", () => {
    const at = (lon: number, lat: number) => ({
      bounds: [lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1] as [number, number, number, number],
      center: [lon, lat] as [number, number],
    });
    const stations = [station("a", 0), station("b", 1, "2026-12-06T07:00:00.000Z")];
    const now = Date.parse("2026-12-06T10:00:00.000Z");
    expect(airState(stations, at(6.9, 50.9), now)).toBeUndefined();
    expect(airState(stations, at(7.5, 50.9), now)).toBe("empty");
    expect(airState(stations, at(2.35, 48.86), now)).toBe("notHere");
    expect(airState([], at(6.9, 50.9), now)).toBe("notHere");
    expect(airState(stations, at(6.9, 50.9), now + 3 * 3600_000)).toEqual({
      old: "2026-12-06T09:00:00.000Z",
    });
  });

  it("finds the newest reading", () => {
    expect(newestReading([station("a", 0, "2026-12-06T08:00:00.000Z"), station("b", 0)])).toBe(
      "2026-12-06T09:00:00.000Z",
    );
    expect(newestReading([])).toBeUndefined();
  });
});
