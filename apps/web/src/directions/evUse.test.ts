import type { ForecastResponse } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { climbM, forecastPoints, tempAt, tripUse, valueAt } from "./evUse.ts";
import type { Maneuver } from "./valhalla.ts";

/** 100 km east on the equator, a vertex every km, at these speeds one after the other. */
function drive(...kmh: number[]) {
  const shape = Array.from({ length: 101 }, (_, i): [number, number] => [i / 111.195, 0]);
  const km = 100 / kmh.length;
  const maneuvers = kmh.map(
    (v, i) =>
      ({
        lengthM: km * 1000,
        timeS: (km / v) * 3600,
        beginShapeIndex: i * km,
        endShapeIndex: (i + 1) * km,
      }) as Maneuver,
  );
  const timeS = maneuvers.reduce((sum, m) => sum + m.timeS, 0);
  return { shape, maneuvers, lengthM: 100_000, timeS };
}
const at = (tempC: number) => [{ alongM: 50_000, tempC }];
/** Kilometres of range in all, for a drive that uses little and one that uses much. */
const range = (...args: Parameters<typeof tripUse>) => {
  const { low, high } = tripUse(...args);
  return [low, high].map((values) => Math.round((values.at(-1) ?? 0) / 1000));
};

describe("tripUse", () => {
  it("takes the carmaker's range at 90 km/h in mild weather, give or take a tenth", () => {
    expect(range(drive(90), [], at(20))).toEqual([90, 110]);
  });

  it("uses more the faster the road", () => {
    expect(range(drive(130), [], at(20))).toEqual([128, 156]);
    // each road with its own speed: not the trip's mean
    const { low } = tripUse(drive(60, 130), [], at(20));
    const middle = low[50] as number;
    expect((low.at(-1) as number) - middle).toBeGreaterThan(middle * 1.5);
  });

  it("uses more in the cold, and heating counts for longer in slow traffic", () => {
    // ADAC (2025): at 0 degrees and 111 km/h on average, 18 cars used 50 % more than the maker says
    const [low, high] = range(drive(111), [], at(0)) as [number, number];
    expect(low).toBeLessThan(150);
    expect(high).toBeGreaterThan(150);
    // Geotab: 81 % of the range is left at 0 degrees with a heat pump, 71 % without
    const more = (kmh: number) => {
      const [cold, mild] = [range(drive(kmh), [], at(0)), range(drive(kmh), [], at(20))];
      return cold.map((v, i) => v / (mild[i] as number));
    };
    expect(more(60)[0]).toBeCloseTo(1 / 0.81, 1);
    expect(more(60)[1]).toBeCloseTo(1 / 0.71, 0);
    expect(more(30)[1]).toBeGreaterThan(more(60)[1] as number);
    // and with the air conditioning on
    expect(range(drive(60), [], at(35))[1]).toBeGreaterThan(range(drive(60), [], at(22))[1] ?? 0);
  });

  it("assumes 10 degrees without a forecast", () => {
    expect(range(drive(90))).toEqual(range(drive(90), [], at(10)));
  });

  it("pays for a climb and gets a part back downhill, but never charges on the way", () => {
    const up = [
      { alongM: 0, heightM: 200 },
      { alongM: 40_000, heightM: 1200 },
    ];
    const flat = range(drive(90), [], at(20)) as [number, number];
    // 1000 m: 6 kWh, as much as 39 km
    expect(range(drive(90), up, at(20))).toEqual([flat[0] + 39, flat[1] + 39]);
    const over = [...up, { alongM: 80_000, heightM: 200 }];
    const [low, high] = range(drive(90), over, at(20)) as [number, number];
    expect(low).toBe(flat[0] + 12);
    expect(high).toBe(flat[1] + 21);
    const steep = [
      { alongM: 0, heightM: 2000 },
      { alongM: 20_000, heightM: 0 },
    ];
    const { low: descent } = tripUse(drive(90), steep, at(20));
    expect(descent[20]).toBe(0);
  });

  it("doesn't take bumps in the height data for hills", () => {
    const bumps = Array.from({ length: 100 }, (_, i) => ({
      alongM: i * 1000,
      heightM: 100 + (i % 2) * 15,
    }));
    expect(climbM(bumps)).toBe(0);
    expect(range(drive(90), bumps, at(20))).toEqual([90, 110]);
  });

  it("goes by the nearest forecast", () => {
    const { high } = tripUse(
      drive(90),
      [],
      [
        { alongM: 25_000, tempC: 20 },
        { alongM: 75_000, tempC: -10 },
      ],
    );
    const half = valueAt(tripUse(drive(90)).cum, high, 50_000);
    expect(half / 1000).toBeGreaterThan(54);
    expect((high.at(-1) as number) - half).toBeGreaterThan(half * 1.3);
  });
});

describe("the weather on the way", () => {
  it("asks for one place per 200 km, for the time the car is there", () => {
    const { shape } = drive(100);
    const trip = { shape: shape.map(([lon]): [number, number] => [lon * 5, 0]), timeS: 18_000 };
    const points = forecastPoints(trip, 0);
    expect(points.map((p) => Math.round(p.alongM / 1000))).toEqual([83, 250, 417]);
    expect(points.map((p) => Math.round(p.time / 60_000))).toEqual([50, 150, 250]);
    expect(forecastPoints({ shape: [], timeS: 0 }, 0)).toEqual([]);
  });

  it("takes the hour's temperature, later the middle of the day's", () => {
    const forecast = {
      hours: [
        { time: "2026-12-25T09:00:00Z", tempC: 3 },
        { time: "2026-12-25T10:00:00Z", tempC: 5 },
      ],
      days: [{ date: "2026-12-27", minC: -4, maxC: 2 }],
    } as Pick<ForecastResponse, "hours" | "days">;
    expect(tempAt(forecast, Date.parse("2026-12-25T09:40:00Z"))).toBe(5);
    expect(tempAt(forecast, Date.parse("2026-12-27T15:00:00Z"))).toBe(-1);
    expect(tempAt(forecast, Date.parse("2027-01-15T15:00:00Z"))).toBeUndefined();
  });
});
