import type { ChargeLocation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  availability,
  boxAround,
  formatChargePrice,
  listLocationFor,
  locationFor,
  nearestLocation,
  placeFromLocation,
} from "./charging.ts";

const loc = (id: string, lngLat: [number, number], available?: number): ChargeLocation => ({
  id,
  lngLat,
  source: "ndw",
  connectors: [
    {
      plug: "type2",
      powerKw: 11,
      dc: false,
      total: 2,
      ...(available !== undefined ? { available } : {}),
    },
  ],
});

describe("charging helpers", () => {
  it("matches the nearest feed location within 60 m", () => {
    const at: [number, number] = [4.9, 52.37];
    const near = loc("near", [4.9003, 52.37]); // ~20 m
    const far = loc("far", [4.902, 52.37]); // ~140 m
    expect(nearestLocation([far, near], at)?.id).toBe("near");
    expect(nearestLocation([far], at)).toBeUndefined();
  });

  it("matches further when the OSM name names the operator", () => {
    const at: [number, number] = [4.9, 52.37];
    const total = { ...loc("total", [4.902, 52.37]), operator: "TotalEnergies" }; // ~140 m
    expect(nearestLocation([total], at, 60, "TotalEnergies Laadstation")?.id).toBe("total");
    expect(nearestLocation([total], at, 60, "Shell Recharge")).toBeUndefined();
  });

  it("shows the feed's own location for a row from the feed, even with another at the spot", () => {
    const at: [number, number] = [10.53, 52.27];
    const a = { ...loc("ocpdb:1", at), source: "ocpdb" as const };
    const b = { ...loc("ocpdb:2", at), source: "ocpdb" as const };
    const register = { ...loc("bnetza:2", at), source: "bnetza" as const };
    const city = { ...register, source: "hamburg" as const };
    const saved = placeFromLocation(city, "Station");
    expect(saved.id).toBe(placeFromLocation(register, "Station").id);
    expect(locationFor([a, register], saved)).toBe(register);
    expect(listLocationFor([a, city])(saved)).toBe(city);
    expect(locationFor([a, b], { id: "charging:ocpdb:ocpdb:2", name: "B", lngLat: at })?.id).toBe(
      "ocpdb:2",
    );
    expect(locationFor([a, b], { id: "osm:node:1", name: "Station", lngLat: at })?.id).toBe(
      "ocpdb:1",
    );
  });

  it("indexes a dense list once, preserving card matches for shared sites and missing ids", () => {
    const at: [number, number] = [4.9, 52.37];
    let reads = 0;
    const locations = Array.from({ length: 500 }, (_, i) => ({
      ...loc(String(i), at),
      get id() {
        reads++;
        return String(i);
      },
    }));
    const match = listLocationFor(locations);
    for (const [i, location] of locations.entries()) {
      expect(match({ id: `charging:ndw:${i}`, name: "A", lngLat: at })).toBe(location);
    }
    expect(reads).toBeLessThanOrEqual(locations.length);
    for (const id of ["osm:node:1", "charging:ndw:missing", "charging:ocpdb:2"]) {
      const place = { id, name: "A", lngLat: at };
      expect(match(place)).toBe(locationFor(locations, place));
    }
  });

  it("sums availability only when live data is there", () => {
    expect(availability(loc("a", [0, 0], 1))).toEqual({ free: 1, total: 2 });
    expect(availability(loc("b", [0, 0]))).toBeUndefined();
  });

  it("requires a live count for every matching group and ignores unknowns on other plugs or speeds", () => {
    const station: ChargeLocation = {
      ...loc("mixed", [0, 0]),
      connectors: [
        { plug: "type2", powerKw: 22, dc: false, total: 3, available: 2 },
        { plug: "ccs", powerKw: 24, dc: true, total: 1 },
        { plug: "ccs", powerKw: 50, dc: true, total: 1, available: 0 },
      ],
    };
    expect(availability(station)).toBeUndefined();
    expect(availability(station, new Set(["ccs"]))).toBeUndefined();
    expect(availability(station, new Set(["chademo"]))).toBeUndefined();
    expect(availability(station, new Set(["ccs", "fast"]))).toEqual({ free: 0, total: 1 });
    expect(availability(station, new Set(["type2"]))).toEqual({ free: 2, total: 3 });
  });

  it("builds a box around a point", () => {
    const [w, s, e, n] = boxAround([4.9, 52.37], 150);
    expect(e - w).toBeCloseTo(0.0044, 3);
    expect(n - s).toBeCloseTo(0.0027, 3);
  });
});

describe("freshStatus", () => {
  it("treats a status older than a day as stale", async () => {
    const { freshStatus } = await import("./charging.ts");
    const now = Date.parse("2026-11-25T12:00:00Z");
    const loc = (updated?: string) =>
      ({
        id: "x",
        lngLat: [0, 0],
        connectors: [],
        source: "ndw",
        ...(updated ? { updated } : {}),
      }) as never;
    expect(freshStatus(loc("2026-11-25T08:00:00Z"), now)).toBe(true);
    expect(freshStatus(loc("2026-11-13T08:00:00Z"), now)).toBe(false);
    expect(freshStatus(loc(), now)).toBe(true);
  });
});

describe("fetchCharging", () => {
  it("answers a box inside a recent complete answer without asking again", async () => {
    const { fetchCharging } = await import("./charging.ts");
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(url);
      return new Response(
        JSON.stringify({
          locations: [loc("in", [4.9, 52.37]), loc("out", [4.95, 52.37])],
          fetched: {},
        }),
      );
    }) as typeof fetch;
    try {
      await fetchCharging([4.8, 52.3, 5.0, 52.4]);
      const inner = await fetchCharging([4.89, 52.36, 4.91, 52.38]);
      expect(calls).toHaveLength(1);
      expect(inner.locations.map((l) => l.id)).toEqual(["in"]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("formatChargePrice", () => {
  it("writes an ad-hoc price in the language's currency format", () => {
    expect(formatChargePrice({ currency: "EUR", kWh: 0.79 }, "en")).toBe("€0.79/kWh");
    expect(formatChargePrice({ currency: "EUR", kWh: 0.79 }, "de")).toBe("0,79\u00a0€/kWh");
    expect(formatChargePrice({ currency: "EUR", kWh: 0.47, kWhMax: 0.57, minute: 0.1 }, "en")).toBe(
      "€0.47–€0.57/kWh + €0.10/min",
    );
    expect(formatChargePrice({ currency: "EUR", session: 1 }, "en")).toMatch(/^€1\.00 /);
  });
});
