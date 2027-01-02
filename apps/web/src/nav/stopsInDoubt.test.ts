import { expect, test } from "vitest";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { countStops, type Signal, signalAt, visitable } from "./stopsInDoubt.ts";

/** Metres east and north of a place in Cologne. */
const at = (east: number, north = 0): LngLat => [6.95 + east / 70_120, 50.943 + north / 111_195];
const NONE = { n: 0, held: 0 };

/** A route with stops at these distances along it. */
const along = (shape: LngLat[], ...stops: number[]) => ({ shape, cum: cumulative(shape), stops });
type Trip = ReturnType<typeof along>;
/** The count when the car is next seen `to` metres along, the route having these stops behind it. */
const seen = (
  trip: Trip,
  from: number | undefined,
  to: number,
  before = NONE,
  close = before.n,
) => {
  const found = trip.stops.filter((m) => m <= to + 40).length;
  const { point, index } = pointAlong(trip.shape, trip.cum, to);
  const snap = { index, point, distanceM: 0, alongM: to };
  return countStops(before, Math.max(found, before.n), close, trip, from, snap);
};

const outAndBack = along([at(0), at(10_000), at(0)], 10_000);

test("seen again on the way back, the car may have turned round before the stop", () => {
  expect(seen(outAndBack, 4000, 13_000)).toEqual({ n: 0, held: 1 });
  // also far beyond its last spot, where the two ways share the road
  expect(seen(outAndBack, 40, 10_900)).toEqual({ n: 0, held: 1 });
});

test("a loop back on another street leaves the same doubt", () => {
  const loop = along([at(0), at(5000), at(5000, 1000), at(0, 1000)], 5500);
  expect(seen(loop, 2000, 9000)).toEqual({ n: 0, held: 1 });
});

test("no doubt when the route leads on past the stop, straight or round a bend", () => {
  expect(seen(along([at(0), at(20_000)], 10_000), 4000, 13_000)).toEqual({ n: 1, held: 0 });
  const bend = along([at(0), at(10_000), at(10_000, 10_000)], 10_000);
  expect(seen(bend, 4000, 16_000)).toEqual({ n: 1, held: 0 });
});

test("no doubt close to the stop, nor for a trip opened on the way back", () => {
  expect(seen(outAndBack, 4000, 10_060)).toEqual({ n: 1, held: 0 });
  expect(seen(outAndBack, 9950, 13_000)).toEqual({ n: 1, held: 0 });
  expect(seen(outAndBack, undefined, 13_000)).toEqual({ n: 1, held: 0 });
  // at the stop itself, in a car park nearer to another part of the route
  expect(seen(outAndBack, 4000, 13_000, NONE, 1)).toEqual({ n: 1, held: 0 });
});

test("several stops missed in one gap are asked about one by one", () => {
  const trip = along([at(0), at(10_000), at(0)], 4050, 8000, 10_000);
  // (the first is 50 m from the last spot)
  expect(seen(trip, 4000, 15_000)).toEqual({ n: 1, held: 2 });
  // the car drove on past the first one, but not for sure to the second
  expect(seen(along([at(0), at(12_000), at(0)], 3000, 12_000), 40, 15_000)).toEqual({
    n: 1,
    held: 1,
  });
});

test("a stop the car is really at counts, also with a later one in doubt", () => {
  const trip = along([at(0), at(12_000), at(0)], 9000, 12_000);
  expect(seen(trip, 40, 15_000, NONE, 1)).toEqual({ n: 1, held: 1 });
});

test("the doubt stays until the car is at the stop, or at a later one", () => {
  const trip = along([at(0), at(10_000), at(0)], 10_000, 17_000);
  const held = { n: 0, held: 1 };
  expect(seen(trip, 13_000, 13_020, held)).toEqual(held);
  expect(seen(trip, 13_000, 13_020, held, 1)).toEqual({ n: 1, held: 0 });
  expect(seen(trip, 16_940, 16_980, held)).toEqual({ n: 2, held: 0 });
});

test("only a gap of a minute, and only near where it ended, counts", () => {
  const from = signalAt(undefined, at(0), 0);
  expect(signalAt(from, at(500), 59_000).gap).toBeUndefined();
  const back = signalAt(from, at(500), 300_000);
  expect(back.gap).toEqual({ from: at(0), to: at(500), ms: 300_000 });
  const on = signalAt(back, at(900), 301_000);
  expect(on.gap).toBe(back.gap);
  expect(signalAt(on, at(1100), 302_000).gap).toBeUndefined();
});

test("the stops the car had the time to be at, in their order", () => {
  const gap = (ms: number): Signal["gap"] => ({ from: at(0), to: at(1000), ms });
  const stops = [at(5000), at(8000)];
  expect(visitable(undefined, stops)).toBe(0);
  expect(visitable(gap(100_000), stops)).toBe(0);
  expect(visitable(gap(200_000), stops)).toBe(1);
  expect(visitable(gap(310_000), stops)).toBe(2);
});
