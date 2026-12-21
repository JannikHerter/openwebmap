import type { ChargeLocation } from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { cumulative, type LngLat } from "../lib/geo.ts";
import { chargingMinutes, pickCharger } from "./ev.ts";

// a straight 100 km route east from Cologne
const shape: LngLat[] = Array.from({ length: 101 }, (_, i) => [6.96 + i * 0.0142, 50.94]);
const cum = cumulative(shape);
const charger = (id: string, lon: number, kw: number, dc = true): ChargeLocation => ({
  id,
  lngLat: [lon, 50.945],
  connectors: [{ plug: dc ? "ccs" : "type2", powerKw: kw, dc, total: 2 }],
  source: "bnetza",
});

describe("pickCharger", () => {
  it("includes both ends of the window and keeps the first visit on a tie", () => {
    const route = [...shape, ...shape.toReversed()];
    const distances = cumulative(route);
    const station = charger("twice", 6.96 + 20 * 0.0142, 150);
    const first = distances[20] as number;
    const last = distances[181] as number;
    expect(pickCharger([station], route, distances, first, last)?.alongM).toBe(first);
    expect(pickCharger([station], route, distances, first + 1, last)?.alongM).toBe(last);
    expect(pickCharger([station], route, distances, first, first)?.alongM).toBe(first);
    expect(pickCharger([station], route, distances, first + 1, first + 2)).toBeUndefined();
  });

  it("accepts exactly 1500 m of detour after a skip, but no more", () => {
    const route: LngLat[] = [
      [0, -1],
      [0, 0],
    ];
    const distances = cumulative(route);
    const pick = (lat: number) =>
      pickCharger([{ ...charger("edge", 0, 150), lngLat: [0, lat] }], route, distances, 0, 120_000);
    const limit = 1500 / EARTH_RADIUS_M / (Math.PI / 180);
    expect(pick(limit)?.alongM).toBe(distances[1]);
    expect(pick(limit + 1e-12)).toBeUndefined();
  });

  it("skips distant stretches even inside the search window", () => {
    const route: LngLat[] = Array.from({ length: 5000 }, (_, i) => [6 + i * 0.001, 50.94]);
    const distances = cumulative(route);
    let reads = 0;
    const counted = new Proxy(route, {
      get(target, key) {
        if (key !== "length") reads++;
        return Reflect.get(target, key);
      },
    });
    const stop = pickCharger([charger("near", 9, 150)], counted, distances, 100_000, 300_000);
    expect(stop?.alongM).toBe(distances[3000]);
    expect(reads).toBeLessThan(200);
  });

  it("takes a high-power charger over a slower one further along, near the route", () => {
    const stop = pickCharger(
      [
        charger("slow", 7.6, 22, false),
        charger("early", 7.4, 150),
        charger("late", 7.8, 50),
        charger("too-late", 8.3, 300),
        { ...charger("far-off", 7.85, 300), lngLat: [7.85, 51.1] },
      ],
      shape,
      cum,
      30_000,
      70_000,
    );
    expect(stop?.location.id).toBe("early");
  });

  it("among chargers of one class, the one furthest along; for the last stop, the middle", () => {
    const options = [charger("a", 7.4, 150), charger("b", 7.6, 175), charger("c", 7.8, 150)];
    expect(pickCharger(options, shape, cum, 30_000, 70_000)?.location.id).toBe("c");
    expect(pickCharger(options, shape, cum, 30_000, 70_000, "middle")?.location.id).toBe("b");
  });
});

describe("pickCharger: plugs and occupancy", () => {
  it("skips CHAdeMO-only stations and prefers one with a free point", () => {
    const chademo: ChargeLocation = {
      ...charger("chademo", 7.8, 100),
      connectors: [{ plug: "chademo", powerKw: 100, dc: true, total: 1 }],
    };
    const full: ChargeLocation = {
      ...charger("full", 7.7, 150),
      connectors: [{ plug: "ccs", powerKw: 150, dc: true, total: 2, available: 0 }],
    };
    const free: ChargeLocation = {
      ...charger("free", 7.4, 50),
      connectors: [{ plug: "ccs", powerKw: 50, dc: true, total: 2, available: 1 }],
    };
    expect(pickCharger([chademo, full, free], shape, cum, 30_000, 70_000)?.location.id).toBe(
      "free",
    );
    // a full one is still better than nothing
    expect(pickCharger([chademo, full], shape, cum, 30_000, 70_000)?.location.id).toBe("full");
  });
});

describe("chargingMinutes", () => {
  it("uses a manual stop for the next leg without inventing its charging time", () => {
    expect(
      chargingMinutes([{ alongM: 100_000 }, { alongM: 180_000, powerKw: 150 }], 280_000, 120_000),
    ).toEqual([undefined, 9]);
  });

  it("charges what the next leg needs", () => {
    // 400 km with 200 km usable: empty at 200 km, the next 100 km need 20 kWh at 127.5 kW
    // ≈ 9 min; empty again at 300 km, 100 km more at 50 kW (42.5 kW) ≈ 28 min
    expect(
      chargingMinutes(
        [
          { alongM: 200_000, powerKw: 150 },
          { alongM: 300_000, powerKw: 50 },
        ],
        400_000,
        200_000,
      ),
    ).toEqual([9, 28]);
    // the last stop 8 km short: a short top-up, not a full charge
    expect(chargingMinutes([{ alongM: 195_000, powerKw: 150 }], 208_000, 200_000)).toEqual([5]);
  });
});

describe("planChargingStops with stops already on the route", () => {
  it("charges at them instead of suggesting new ones", async () => {
    const { planChargingStops } = await import("./ev.ts");
    // 300 km straight east, 250 km range (200 km usable), a charger already at 150 km
    const long: LngLat[] = Array.from({ length: 301 }, (_, i) => [6 + i * 0.0142, 50.94]);
    const stops = await planChargingStops(long, 250, undefined, [150_000]);
    expect(stops).toEqual([]);
  });
});
