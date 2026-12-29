import type { TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  closedRoadsOn,
  plannedClosedRoadsOn,
  plannedEventMatcher,
  routeEventMatcher,
} from "./routeEvents.ts";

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
    const line: LngLat[] = [
      [7.02, 51],
      [7.08, 51],
    ];
    const driven = encodePolyline(line, 6);
    const back = encodePolyline(line.toReversed(), 6);
    const closed = (coordinates: LngLat[], ...closedRoads: string[]) =>
      closedRoadsOn(road)({
        kind: "closure",
        geometry: { type: "LineString", coordinates },
        closedRoads,
      });
    expect(closed(line, driven, back)).toEqual([driven]);
    expect(closed(line.toReversed(), driven, back)).toEqual([driven]);
    // only the other direction is closed, or the road isn't known
    expect(closed(line.toReversed(), back)).toBeUndefined();
    expect(closed(line.toReversed())).toBeUndefined();
  });

  it("doesn't tell a drive that ends at the pier that the ferry doesn't run", () => {
    const pier: LngLat = [7.1, 51];
    const ferry: LngLat[] = [pier, [7.11, 51]];
    const suspended = {
      kind: "closure" as const,
      geometry: { type: "Point" as const, coordinates: pier },
      closedRoads: [ferry, ferry.toReversed()].map((r) => encodePolyline(r, 6)),
    };
    expect(matches(suspended)).toBe(false);
    expect(routeEventMatcher([...road, [7.11, 51]])(suspended)).toBe(true);
  });

  it("accepts a stretch that begins where the route turns into it", () => {
    const turn: LngLat = [7.02, 51];
    const onTurn = routeEventMatcher([[7.02, 50.99], turn, [7.1, 51]]);
    const at = (coordinates: LngLat[], ...roads: LngLat[][]) =>
      onTurn({
        kind: "closure",
        geometry: { type: "LineString", coordinates },
        closedRoads: roads.map((r) => encodePolyline(r, 6)),
      });
    const after: LngLat[] = [turn, [7.03, 51]];
    expect(at(after)).toBe(true);
    // too short to look past the turn: the road the service names tells
    const short: LngLat[] = [turn, [7.0205, 51]];
    expect(at(short, short)).toBe(true);
    // the other carriageway, up to the turn
    const other: LngLat[] = [
      [7.03, 51.0002],
      [7.02, 51.0002],
    ];
    expect(at(other)).toBe(false);
    expect(at(after, other)).toBe(false);
    // the road opposite, which ends at the turn
    expect(at([[7.01, 51], [7.0197, 51], turn])).toBe(false);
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

it("checks a road on the return drive too, including work starting partway along it", () => {
  const at = (time: string) => Date.parse(`2026-12-10T${time}:00Z`);
  const legs = [
    { endIndex: 1, leave: at("09:00"), arrive: at("09:20") },
    { endIndex: 2, leave: at("11:00"), arrive: at("11:20") },
  ];
  const there: LngLat[] = [
    [7, 51],
    [7.1, 51],
    [7, 51],
  ];
  const matches = plannedEventMatcher(there, legs);
  const report: TrafficEvent = {
    id: "return",
    source: "autobahn",
    kind: "roadworks",
    title: "",
    description: [],
    active: false,
    blocking: false,
    updatedAt: "",
    geometry: {
      type: "LineString",
      coordinates: [
        [7.08, 51],
        [7.02, 51],
      ],
    },
  };
  // Westbound between 11:04 and 11:16. A site active only during the stay doesn't count.
  expect(matches({ ...report, startsAt: "2026-12-10T11:10:00Z" })).toBe(true);
  expect(
    matches({ ...report, startsAt: "2026-12-10T09:30:00Z", endsAt: "2026-12-10T10:45:00Z" }),
  ).toBe(false);
  expect(matches({ ...report, active: true, kind: "jam" })).toBe(false);
  expect(matches(report)).toBe(false);

  // Where the closed road is known, its directions count on each drive, not the line's.
  const west: LngLat[] = [
    [7.08, 51],
    [7.02, 51],
  ];
  const [westbound, eastbound] = [west, west.toReversed()].map((r) => encodePolyline(r, 6)) as [
    string,
    string,
  ];
  const closed = (startsAt: string, endsAt: string, ...closedRoads: string[]) =>
    plannedClosedRoadsOn(
      there,
      legs,
    )({
      ...report,
      kind: "closure",
      closedRoads,
      startsAt: `2026-12-10T${startsAt}:00Z`,
      endsAt: `2026-12-10T${endsAt}:00Z`,
    });
  expect(closed("09:10", "10:00", westbound, eastbound)).toEqual([eastbound]);
  expect(closed("11:10", "12:00", westbound, eastbound)).toEqual([westbound]);
  expect(closed("09:10", "12:00", westbound, eastbound)).toEqual([eastbound, westbound]);
  expect(closed("11:10", "12:00", eastbound)).toBeUndefined();

  // The same report spans a stop at 7.05. Only the time spent driving counts.
  const across = plannedEventMatcher(
    [
      [7.1, 51],
      [7.05, 51],
      [7, 51],
    ],
    legs,
  );
  expect(across({ ...report, startsAt: "2026-12-10T11:10:00Z" })).toBe(true);
  expect(
    across({ ...report, startsAt: "2026-12-10T09:30:00Z", endsAt: "2026-12-10T10:45:00Z" }),
  ).toBe(false);
});
