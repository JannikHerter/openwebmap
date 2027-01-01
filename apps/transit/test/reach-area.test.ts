import { expect, it } from "vitest";
import { distanceM, METRES_PER_DEG_LAT, metresPerDegLon } from "../src/geo.ts";
import { type ReachArea, reachAreas } from "../src/reach-area.ts";
import { offset } from "./fakes.ts";

const HOME = { lat: 48.4, lon: 10 };
const SPEED = 1.3; // (with the detour of 1.3: a metre a second as the crow flies)

const km2 = (ring: Array<[number, number]>) => {
  let sum = 0;
  for (const [i, [x, y]] of ring.entries()) {
    const [px, py] = ring.at(i - 1) as [number, number];
    sum += px * y - x * py;
  }
  return (sum / 2) * METRES_PER_DEG_LAT * metresPerDegLon(HOME.lat) * 1e-6;
};
const outer = (a: ReachArea | undefined, i = 0) =>
  a?.geometry.coordinates[i]?.[0] as Array<[number, number]>;

it("draws how far one can walk from the start and from the stops, 20 minutes at most", async () => {
  const stops = [{ ...offset(HOME, 0, 10_000), travelS: 1500 }];
  const [far, near] = await reachAreas(HOME, stops, [20, 30], SPEED);
  expect([far?.properties.contour, near?.properties.contour]).toEqual([30, 20]);
  expect(near?.geometry.coordinates).toHaveLength(1);
  expect(far?.geometry.coordinates).toHaveLength(2);
  // 300 s are left at the stop: 300 m; from the start 1200 m
  const [small, big] = [outer(far, 0), outer(far, 1)];
  for (const [lon, lat] of big) expect(distanceM(HOME, { lat, lon })).toBeCloseTo(1200, -2);
  expect(km2(small)).toBeCloseTo(Math.PI * 0.3 ** 2, 1);
  expect(km2(big) / (Math.PI * 1.2 ** 2)).toBeCloseTo(1, 1);
  // closed, as GeoJSON wants it
  expect(big[0]).toEqual(big.at(-1));
  // the minutes are written on its line, in the north of the biggest piece
  expect(big).toContainEqual(far?.properties.label);
  expect(Math.max(...big.map(([, lat]) => lat))).toBe(far?.properties.label[1]);
});

it("merges what overlaps, and leaves a gap only where it is big enough to see", async () => {
  // a ring of stops around the start, its own circle too small to fill the middle
  const ring = (radius: number) =>
    Array.from({ length: 24 }, (_, i) => ({
      ...offset(HOME, radius * Math.sin((i * Math.PI) / 12), radius * Math.cos((i * Math.PI) / 12)),
      travelS: 0,
    }));
  const from = offset(HOME, 0, 3000);
  const [wide] = await reachAreas(from, ring(3000), [20], SPEED);
  expect(wide?.geometry.coordinates.map((p) => p.length)).toEqual([2]);
  const [edge, gap] = (wide as ReachArea).geometry.coordinates[0] as Array<Array<[number, number]>>;
  expect(km2(edge as Array<[number, number]>)).toBeGreaterThan(Math.PI * 4 ** 2);
  // (the other way round than the edge)
  expect(km2(gap as Array<[number, number]>)).toBeCloseTo(-Math.PI * 1.8 ** 2, 0);
  const [filled] = await reachAreas(offset(HOME, 0, 1500), ring(1500), [20], SPEED);
  expect(filled?.geometry.coordinates.map((p) => p.length)).toEqual([1]);
});

it("leaves out a stop reached with hardly time for a step, but never the start", async () => {
  const stops = [{ ...offset(HOME, 0, 10_000), travelS: 1700 }];
  const [far, near] = await reachAreas(HOME, stops, [30, 3], SPEED);
  expect(far?.geometry.coordinates).toHaveLength(1);
  expect(near?.geometry.coordinates).toHaveLength(1);
  expect(km2(outer(near))).toBeLessThan(0.25);
});

it("connects two circles that only touch at a corner of the grid as one shape or two, never a broken one", async () => {
  for (let apart = 2300; apart < 2500; apart += 10) {
    const stops = [{ ...offset(HOME, apart * 0.7, apart * 0.7), travelS: 0 }];
    const [area] = await reachAreas(HOME, stops, [20], SPEED);
    const total = area?.geometry.coordinates.reduce((sum, [r]) => sum + km2(r as never), 0) ?? 0;
    expect(total).toBeCloseTo(2 * Math.PI * 1.2 ** 2, 0);
  }
});

it("a phone gets few enough corners, however many stops there are", {
  timeout: 60_000,
}, async () => {
  const stops = Array.from({ length: 1500 }, (_, i) => ({
    ...offset(HOME, (i % 40) * 3100, Math.floor(i / 40) * 3100),
    travelS: 2400 + (i % 700),
  }));
  const areas = await reachAreas(HOME, stops, [45, 60], SPEED);
  const rings = areas.flatMap((a) => a.geometry.coordinates.flat());
  expect(rings.length).toBeGreaterThan(1500);
  // (about the least that many separate circles take)
  expect(rings.reduce((n, r) => n + r.length, 0) / rings.length).toBeLessThan(8);
});
