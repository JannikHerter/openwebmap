import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { routeEventGeometry, routeEventMatcher } from "./routeEvents.ts";

describe("matching traffic reports to the route", () => {
  const road: LngLat[] = [
    [7, 51],
    [7.1, 51],
  ];
  const matches = routeEventMatcher(road);
  const line = (...coordinates: LngLat[]) =>
    matches({ geometry: { type: "LineString", coordinates } });

  it("accepts a point within 40 m and only stretches used in the same direction", () => {
    expect(matches({ geometry: { type: "Point", coordinates: [7, 51.00035] } })).toBe(true);
    expect(matches({ geometry: { type: "Point", coordinates: [7, 51.00037] } })).toBe(false);
    expect(line([6.9, 51], [7.02, 51], [7.08, 51], [7.2, 51])).toBe(true);
    expect(line([7.08, 51], [7.02, 51])).toBe(false);
    expect(line([7.02, 51], [7.02, 51.002])).toBe(false);
    // First and last points are on the road, but at the first one it crosses the road.
    expect(line([7.02, 51], [7.02, 51.002], [7.08, 51])).toBe(false);
  });

  it("gives a closure of both directions in driving order, whichever way it is drawn", () => {
    const geometryOn = routeEventGeometry(road);
    const both = (...coordinates: LngLat[]) =>
      geometryOn({ geometry: { type: "LineString", coordinates }, bothDirections: true });
    const driven = {
      type: "LineString",
      coordinates: [
        [7.02, 51],
        [7.08, 51],
      ],
    };
    expect(both([7.02, 51], [7.08, 51])).toEqual(driven);
    expect(both([7.08, 51], [7.02, 51])).toEqual(driven);
    // still not one of a crossing road, or beside the route
    expect(both([7.02, 51], [7.02, 51.002])).toBeUndefined();
    expect(both([7.08, 51.0005], [7.02, 51.0005])).toBeUndefined();
  });
});
