import { encodePolyline } from "@openwebmap/shared/polyline";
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
    matches({ kind: "closure", geometry: { type: "LineString", coordinates } });

  it("accepts a point within 40 m and only stretches used in the same direction", () => {
    expect(
      matches({ kind: "closure", geometry: { type: "Point", coordinates: [7, 51.00035] } }),
    ).toBe(true);
    expect(
      matches({ kind: "closure", geometry: { type: "Point", coordinates: [7, 51.00037] } }),
    ).toBe(false);
    expect(line([6.9, 51], [7.02, 51], [7.08, 51], [7.2, 51])).toBe(true);
    expect(line([7.08, 51], [7.02, 51])).toBe(false);
    expect(line([7.02, 51], [7.02, 51.002])).toBe(false);
    // First and last points are on the road, but at the first one it crosses the road.
    expect(line([7.02, 51], [7.02, 51.002], [7.08, 51])).toBe(false);
  });

  it("goes by the closed road's directions, whichever way the publisher drew the line", () => {
    const geometryOn = routeEventGeometry(road);
    const driven: LngLat[] = [
      [7.02, 51],
      [7.08, 51],
    ];
    const back = driven.toReversed();
    const closed = (coordinates: LngLat[], ...roads: LngLat[][]) =>
      geometryOn({
        kind: "closure",
        geometry: { type: "LineString", coordinates },
        closedRoads: roads.map((r) => encodePolyline(r, 6)),
      });
    // in driving order, for the spots a detour leaves out
    const onRoute = { type: "LineString", coordinates: driven };
    expect(closed(driven, driven, back)).toEqual(onRoute);
    expect(closed(back, driven, back)).toEqual(onRoute);
    expect(closed(back, driven)).toEqual(onRoute);
    // a line that starts with a corner says nothing about the direction
    const corner: LngLat[] = [[7.02, 51.0002], ...driven];
    expect(closed(corner, driven)).toEqual({ type: "LineString", coordinates: corner });
    // only the other direction is closed, or the road isn't known
    expect(closed(back, back)).toBeUndefined();
    expect(closed(back)).toBeUndefined();
  });

  it("tells the closed road from an open one beside it by the road the service names", () => {
    // a lane 20 m beside the route, joined to it at both ends (the A1's reversible one)
    const lane: LngLat[] = [
      [7.01, 51],
      [7.012, 51.00018],
      [7.068, 51.00018],
      [7.07, 51],
    ];
    const closed = (...roads: LngLat[][]) =>
      matches({
        kind: "closure",
        geometry: { type: "LineString", coordinates: lane },
        closedRoads: roads.map((r) => encodePolyline(r, 6)),
      });
    const driven: LngLat[] = [
      [7.01, 51],
      [7.07, 51],
    ];
    expect(line(...lane)).toBe(true);
    expect(closed(lane)).toBe(false);
    expect(closed(lane, lane.toReversed())).toBe(false);
    // the publisher's line may be off: the route's own road is closed
    expect(closed(driven)).toBe(true);
    expect(closed(lane, driven)).toBe(true);
    // only the other way
    expect(closed(driven.toReversed())).toBe(false);
    // the route joins the closed road for its last 140 m
    expect(
      closed([
        [7.01, 51.01],
        [7.066, 51],
        [7.068, 51],
      ]),
    ).toBe(true);
    // a closed exit leaves the route's road slowly (3 m after 40 m); a short one is all closed
    expect(
      closed([
        [7.02, 51],
        [7.03, 51.00047],
      ]),
    ).toBe(false);
    expect(
      closed([
        [7.02, 51],
        [7.0203, 51],
      ]),
    ).toBe(true);
    // there and back on one road (a stop in a dead end), closed for one of the two or both
    const back = routeEventMatcher([
      [7, 51],
      [7.03, 51.01],
      [7.07, 51.013],
      [7.03, 51.01],
      [7, 51],
    ]);
    const part: LngLat[] = [
      [7.03, 51.01],
      [7.07, 51.013],
    ];
    for (const roads of [[part], [part.toReversed()], [part, part.toReversed()]])
      expect(
        back({
          kind: "closure",
          geometry: { type: "LineString", coordinates: part },
          closedRoads: roads.map((r) => encodePolyline(r, 6)),
        }),
      ).toBe(true);
    // a closed side street drawn 10 m into the route's road
    expect(
      closed([
        [7.05, 51.002],
        [7.05, 51],
        [7.05014, 51],
      ]),
    ).toBe(false);
  });
});
