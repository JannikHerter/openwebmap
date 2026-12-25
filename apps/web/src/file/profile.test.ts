import { describe, expect, it } from "vitest";
import { LineReader, MAX_POINTS } from "../importer/shapes.ts";
import type { LngLat } from "../lib/geo.ts";
import { boundsOf } from "./openFile.ts";
import { lengthM, MAX_DRAWN, MAX_SAMPLES, profileOf, sample } from "./profile.ts";

/*
 * The Android app's core/file/ProfileTest.kt has the same numbers.
 */

/** 0.001° of latitude: 111.2 m. */
const north = (n: number, from = 50): LngLat[] =>
  Array.from({ length: n }, (_, i) => [6, from + i / 1000]);

describe("a track's length", () => {
  it("doesn't count the way across a gap", () => {
    const [a, b] = [{ points: north(11) }, { points: north(11, 51) }];
    expect(lengthM([a])).toBeCloseTo(1112, 0);
    expect(lengthM([a, b])).toBeCloseTo(2224, 0);
    expect(lengthM([{ points: north(1) }])).toBe(0);
  });
  it("is the short way across the 180° line", () => {
    const line = new LineReader();
    for (const at of [
      [179.99, 0],
      [-179.99, 0],
      [179.98, 0],
    ] as LngLat[])
      line.add(at);
    expect(lengthM([line.done() as NonNullable<ReturnType<LineReader["done"]>>])).toBeCloseTo(
      5560,
      -1,
    );
  });
});

describe("a track's heights", () => {
  it("are read every 30 m, and at each end", () => {
    const { points, distancesM, starts, heightsM } = sample([
      { points: north(2) },
      { points: north(2, 51) },
    ]);
    expect(distancesM.map(Math.round)).toEqual([0, 30, 60, 90, 111, 111, 141, 171, 201, 222]);
    expect(starts).toEqual([0, 5]);
    expect(points[4]).toEqual([6, 50.001]);
    expect(points[5]).toEqual([6, 51]);
    expect(heightsM).toBeUndefined();
  });

  it("count the climb of each part, and no climb between them", () => {
    // up 100 m, then a part that lies 500 m higher and goes down 50 m
    const up = { points: north(11), heights: Array.from({ length: 11 }, (_, i) => 100 + i * 10) };
    const down = {
      points: north(11, 51),
      heights: Array.from({ length: 11 }, (_, i) => 700 - i * 5),
    };
    const samples = sample([up, down]);
    const profile = profileOf(samples, samples.heightsM as number[]);
    // (smoothed like a route's: a little less at the ends)
    expect(profile?.ascentM).toBeGreaterThan(90);
    expect(profile?.ascentM).toBeLessThanOrEqual(100);
    expect(profile?.descentM).toBeGreaterThan(40);
    expect(profile?.descentM).toBeLessThanOrEqual(50);
    expect(profile?.starts).toEqual(samples.starts);
  });

  it("adds up a climb that is cut into short pieces", () => {
    // 100 pieces of 111 m, 4 m up in each, and 1 m more while the watch was paused
    const lines = Array.from({ length: 100 }, (_, i) => ({
      points: north(2, 50 + i / 500),
      heights: [i * 5, i * 5 + 4],
    }));
    const samples = sample(lines);
    const profile = profileOf(samples, samples.heightsM as number[]);
    expect(profile?.ascentM).toBeGreaterThan(385);
    expect(profile?.ascentM).toBeLessThanOrEqual(400);
    expect(profile?.descentM).toBe(0);
  });

  it("fills single gaps, and says nothing when too much is missing", () => {
    const heights = [100, Number.NaN, 120, 130, 140, 150, 160, 170, 180, 190, 200];
    const samples = sample([{ points: north(11), heights }]);
    expect(samples.heightsM?.[4]).toBeCloseTo(110.8, 0);
    expect(profileOf(samples, samples.heightsM as number[])).toBeDefined();
    const half = samples.points.map((_, i) => (i % 2 ? 100 : Number.NaN));
    expect(profileOf(samples, half)).toBeUndefined();
    // a single point has no profile
    const point = sample([{ points: north(1), heights: [5] }]);
    expect(profileOf(point, [5])).toBeUndefined();
  });
});

describe("a very long track", () => {
  it("costs a fixed number of samples and drawn points, and keeps its summit", () => {
    // 100,000 points: ten days, one every few seconds
    const points: LngLat[] = Array.from({ length: 100_000 }, (_, i) => [6 + i / 10_000, 50]);
    const samples = sample([{ points }]);
    expect(samples.points.length).toBeLessThanOrEqual(MAX_SAMPLES + 2);
    const heights = samples.points.map(() => 100);
    heights[12_345] = 2_000;
    const profile = profileOf(samples, heights);
    expect(profile?.points.length).toBeLessThanOrEqual(MAX_DRAWN);
    expect(Math.max(...(profile?.heightsM ?? []))).toBe(2_000);
  });

  it("is looked through once, not once a point", () => {
    // as many lines as points allow: what looks for a line's start must not begin again each time
    let reads = 0;
    const count = MAX_POINTS / 10;
    const lines = Array.from({ length: count / 2 }, (_, i) => ({ points: north(2, i / 1000) }));
    const samples = sample(lines);
    const starts = new Proxy(samples.starts, {
      get(target, key, self) {
        reads++;
        return Reflect.get(target, key, self);
      },
    });
    profileOf(
      { ...samples, starts },
      samples.points.map((_, i) => i % 50),
    );
    expect(reads).toBeLessThan(10 * lines.length);
  });
});

describe("where a file is", () => {
  it("is one box, also across the 180° line", () => {
    const at = (...points: LngLat[]) => ({ name: "", lines: [{ points }], areas: [] });
    expect(boundsOf([at([179, -17], [181, -16]), at([-179.5, -18])], [[178, -17]])).toEqual([
      178, -18, 181, -16,
    ]);
    expect(boundsOf([at([5, 5])])).toEqual([5, 5, 5, 5]);
    expect(boundsOf([])).toBeUndefined();
  });
});
