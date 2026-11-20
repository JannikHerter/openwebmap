import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { alongTheLine, insertIndex, samplePoints } from "./alongRoute.ts";

// a 22 km straight line north (0.2° latitude)
const line: LngLat[] = Array.from({ length: 21 }, (_, i) => [7, 50 + i * 0.01]);
const place = (id: string, lngLat: LngLat): Place => ({ id, name: id, lngLat });

describe("search along the route", () => {
  it("samples overlapping circles along the whole route", () => {
    const { points, radiusKm } = samplePoints(line);
    expect(points[0]).toEqual(line[0]);
    expect(points.at(-1)?.[1]).toBeCloseTo(50.2, 6);
    // spacing between samples is covered by two radii
    const spacingKm = 22.2 / (points.length - 1);
    expect(radiusKm * 2).toBeGreaterThanOrEqual(spacingKm);
  });

  it("keeps places near the line, once, in route order", () => {
    const result = alongTheLine(line, [
      place("late", [7.001, 50.15]),
      place("early", [6.999, 50.02]),
      place("early", [6.999, 50.02]),
      place("far", [7.1, 50.1]), // ~7 km east
    ]);
    expect(result.map((p) => p.id)).toEqual(["early", "late"]);
    expect(result[0]?.offRouteM).toBeLessThan(100);
  });

  it("inserts a stop before the first later waypoint", () => {
    const waypoints: LngLat[] = [
      [7, 50],
      [7, 50.1],
      [7, 50.2],
    ];
    expect(insertIndex(line, waypoints, 5_000)).toBe(1);
    expect(insertIndex(line, waypoints, 15_000)).toBe(2);
  });
});
