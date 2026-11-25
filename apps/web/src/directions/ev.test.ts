import type { ChargeLocation } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { cumulative, type LngLat } from "../lib/geo.ts";
import { pickCharger } from "./ev.ts";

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
