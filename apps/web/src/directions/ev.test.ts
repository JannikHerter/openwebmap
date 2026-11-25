import type { ChargeLocation } from "@openwebmap/shared";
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
  it("takes the fast charger furthest along within reach, near the route", () => {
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
    expect(stop?.location.id).toBe("late");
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
  it("estimates each stop from the energy used since the last one", () => {
    const loc = charger("a", 7, 150);
    // 200 km at 0.2 kWh/km = 40 kWh at 127.5 kW ≈ 19 min; then 100 km at 50 kW ≈ 28 min
    expect(
      chargingMinutes([
        { location: loc, alongM: 200_000, powerKw: 150 },
        { location: loc, alongM: 300_000, powerKw: 50 },
      ]),
    ).toEqual([19, 28]);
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
