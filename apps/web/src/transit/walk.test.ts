import { expect, test } from "vitest";
import type { Route } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { queryFromState } from "../lib/url.ts";
import type { Place } from "../search/photon.ts";
import { type AppState, initialState, reducer } from "../state.tsx";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import {
  type MotisItinerary,
  parseItinerary,
  type TransitItinerary,
  type TransitLeg,
} from "./motis.ts";
import { hasWay, isPlanned, mappedWay, rideToCatch } from "./walk.ts";

/*
 * RB 48 Köln Hbf 17:52 – Köln Messe/Deutz 17:54, a change of platform of 2 minutes, ICE 17:58 –
 * Düsseldorf 18:24, 113 m on foot. If the RB is missed: an ICE from Köln Hbf, 18:11 – 18:32.
 * The same tests as core/api/TransitWalkTest.kt.
 */
const plan = plans.itineraries as unknown as MotisItinerary[];
const at = (time: string) => Date.parse(`2026-11-20T${time}Z`);
const parse = (i: number) => parseItinerary(plan[i] as MotisItinerary);

/** The trip with its legs changed, leg by leg. */
function trip(changes: Record<number, Partial<TransitLeg>> = {}): TransitItinerary {
  const found = parse(0);
  return { ...found, legs: found.legs.map((leg, i) => ({ ...leg, ...changes[i] })) };
}
const walk = (changes: Partial<TransitLeg> = {}) => trip({ 0: changes }).legs[0] as TransitLeg;
const way = (): TransitItinerary => {
  const next = parse(1);
  return { ...next, legs: next.legs.slice(1) };
};

test("minutes to spare at the ride after a walk", () => {
  const ride = rideToCatch(trip(), 0, at("17:48:30"));
  expect(ride?.leg.line).toBe("RB 48");
  expect(ride).toMatchObject({ spareMin: 3 });
  expect(ride?.why).toBeUndefined();
  expect(rideToCatch(trip(), 0, at("17:51:20"))).toMatchObject({ spareMin: 0 });
  // the change of platform leads to the ICE
  expect(rideToCatch(trip(), 2, at("17:56:00"))).toMatchObject({ spareMin: 2 });
  // the last walk leads to no ride
  expect(rideToCatch(trip(), 4, at("18:26:00"))).toBeUndefined();
});

test("too late: by how much, and the way on that can still be taken", () => {
  const missed = { 1: { ifMissed: { risky: false, trip: way() } } };
  const ride = rideToCatch(trip(missed), 0, at("17:53:30"));
  expect(ride).toMatchObject({ why: "missed", spareMin: -2 });
  expect(ride?.wayOn?.legs[0]?.start).toBe(at("18:11:00"));
  // that one has left too
  expect(rideToCatch(trip(missed), 0, at("18:12:00"))?.wayOn).toBeUndefined();
  // or it goes from a stop further away: how long the way there takes isn't known
  const far = way();
  const [first] = far.legs;
  if (first) first.from = { ...first.from, lngLat: [6.975831, 50.940661] };
  const other = { 1: { ifMissed: { risky: false, trip: far } } };
  expect(rideToCatch(trip(other), 0, at("17:53:30"))?.wayOn).toBeUndefined();
});

test("a ride that is cancelled or leaves out the stop can't be caught, however early one is", () => {
  const early = at("17:40:00");
  expect(rideToCatch(trip({ 1: { cancelled: true } }), 0, early)?.why).toBe("cancelled");
  const { from } = trip().legs[1] as TransitLeg;
  const skips = { 1: { from: { ...from, cancelled: true } } };
  expect(rideToCatch(trip(skips), 0, early)?.why).toBe("skipped");
});

test("a change of platform has no way to describe, a walk has", () => {
  const { legs } = trip();
  expect(legs.map(hasWay)).toEqual([true, false, false, false, true]);
});

test("another trip opened while walking is not the walk's connection any more", () => {
  const from: Place = { id: "a", name: "Cathedral", lngLat: [6.9583, 50.943] };
  const to: Place = { id: "b", name: "Museum", lngLat: [6.94, 50.93] };
  const open: AppState = {
    ...initialState,
    ...{ view: "directions", mode: "transit", waypoints: [from, from] },
    ...{ itineraries: [trip()], selectedRoute: 0, routeStatus: "ready" },
  };
  const route = { shape: LINE, lengthM: 106 } as Route;
  const walking = reducer(open, { type: "startWalk", leg: 0, route, options: open.options });
  // the address stays the connection's
  expect(queryFromState(walking)).toBe(queryFromState(open));
  const next = reducer(walking, { type: "openDirections", to });
  expect(queryFromState(next)).toContain("Museum");
  expect(next.walk).toBeUndefined();
});

/** About 100 m east, then the straight bit to a platform, 71 m north. */
const LINE: LngLat[] = [
  [7, 50],
  [7.0007, 50],
  [7.0014, 50],
  [7.0014, 50.00064],
];

test("the straight bit to a platform isn't part of the way", () => {
  const { line, restM } = mappedWay(walk({ shape: LINE, distanceM: 100 }));
  expect(line).toEqual(LINE.slice(0, 3));
  expect(Math.round(restM)).toBe(71);
  // from a platform to the street
  const back = mappedWay(walk({ shape: LINE.toReversed(), distanceM: 100 }));
  expect(back.line).toEqual(LINE.slice(0, 3).toReversed());
  // a walk that is on the map all the way
  expect(mappedWay(walk({ shape: LINE, distanceM: 171 }))).toEqual({ line: LINE, restM: 0 });
});

test("only the way that was planned counts, not one beside it or half of it", () => {
  const leg = walk({ shape: LINE, distanceM: 100 });
  const shape = LINE.slice(0, 3);
  expect(isPlanned(leg, { shape, lengthM: 104 })).toBe(true);
  expect(isPlanned(leg, { shape: LINE.slice(0, 2), lengthM: 50 })).toBe(false);
  // round the block
  const round: LngLat[] = [...shape.slice(0, 2), [7.0007, 49.9997], [7.0014, 49.9997]];
  expect(isPlanned(leg, { shape: round, lengthM: 110 })).toBe(false);
});
