import { describe, expect, it } from "vitest";
import { kilometres, miles } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import {
  areaM2,
  change,
  drawn,
  formatArea,
  lengthM,
  middle,
  redo,
  type Shape,
  undo,
  unwrap,
  without,
} from "./outline.ts";

// (Android: core/geo/OutlineTest.kt has the same cases and numbers)

/** A box along meridians and parallels. Its area on the sphere is R² · Δλ · (sin φ₂ - sin φ₁). */
const box = (west: number, south: number, east: number, north: number): LngLat[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];

describe("areaM2", () => {
  it("agrees with the lengths in a garden", () => {
    // 0.0003° by 0.0002° in Cologne: 21.02 m by 22.24 m
    const garden = box(6.9583, 50.9413, 6.9586, 50.9415);
    const [a, b, c] = garden as [LngLat, LngLat, LngLat];
    const sides =
      lengthM({ points: [a, b], closed: false }) * lengthM({ points: [b, c], closed: false });
    expect(areaM2(garden)).toBeCloseTo(467.48, 1);
    expect(areaM2(garden)).toBeCloseTo(sides, 1);
    // whichever way round, and with a spot tapped twice
    expect(areaM2(garden.toReversed())).toBeCloseTo(467.48, 1);
    expect(areaM2([a, a, ...garden.slice(1), a])).toBeCloseTo(467.48, 1);
  });

  it("is right for a country", () => {
    // Colorado's box: 268,995 km² on this sphere (269,601 km² with its real border on the ellipsoid)
    expect((areaM2(box(-109.05, 37, -102.05, 41)) as number) / 1e6).toBeCloseTo(268_995, -1);
    // slanted pieces of 2000 km, against the same outline in pieces of 20 km
    const big: LngLat[] = [
      [-9, 38],
      [28, 41],
      [25, 60],
    ];
    const fine = big.flatMap((a, i) => {
      const b = big[(i + 1) % 3] as LngLat;
      const halves = (from: LngLat, to: LngLat, depth: number): LngLat[] => {
        if (!depth) return [from];
        const m = middle(from, to);
        return [...halves(from, m, depth - 1), ...halves(m, to, depth - 1)];
      };
      return halves(a, b, 7);
    });
    const area = areaM2(big) as number;
    expect(Math.abs(area / (areaM2(fine) as number) - 1)).toBeLessThan(3e-4);
  });

  it("goes the short way across the date line", () => {
    const here = areaM2(box(8, -18, 10, -16)) as number;
    const fiji: LngLat[] = [
      [179, -18],
      [-179, -18],
      [-179, -16],
      [179, -16],
    ];
    expect(areaM2(fiji)).toBeCloseTo(here, -3);
    expect(unwrap(fiji).map(([lon]) => lon)).toEqual([179, 181, 181, 179]);
    expect(middle([179, 0], [181, 0])[0]).toBe(180);
  });

  it("has no number for an outline that crosses or touches itself", () => {
    // a bow tie: its halves would cancel out
    const [a, b, c, d] = box(0, 0, 1, 1) as [LngLat, LngLat, LngLat, LngLat];
    expect(areaM2([a, c, b, d])).toBeUndefined();
    // through a shared corner, and along its own side
    expect(areaM2([[0.5, 0.5], a, b, [0.5, 0.5], c, d])).toBeUndefined();
    expect(areaM2([a, b, c, [0.8, 0], [0.2, 0], d])).toBeUndefined();
    // a dent isn't a crossing
    expect(areaM2([a, b, c, [0.5, 0.5], d])).toBeGreaterThan(0);
    // across the date line too
    expect(
      areaM2([
        [179, 0],
        [-179, 1],
        [-179, 0],
        [179, 1],
      ]),
    ).toBeUndefined();
  });

  it("is nothing for fewer than three spots or a straight line", () => {
    expect(areaM2([])).toBe(0);
    expect(areaM2([[7, 51]])).toBe(0);
    expect(areaM2(box(7, 51, 7, 52))).toBe(0);
  });
});

it("a closed shape's length is its perimeter", () => {
  const points = box(7, 0, 7.001, 0.001);
  expect(lengthM({ points, closed: false })).toBeCloseTo(3 * 111.195, 1);
  expect(lengthM({ points, closed: true })).toBeCloseTo(4 * 111.195, 1);
  expect(drawn({ points, closed: true })).toHaveLength(5);
});

it("undo and redo take back every step, a new one drops what was undone", () => {
  const line = (...lons: number[]): Shape => ({
    points: lons.map((lon): LngLat => [lon, 0]),
    closed: false,
  });
  let h = { now: line(1), past: [], undone: [] } as Parameters<typeof undo>[0];
  expect(undo(h)).toBe(h);
  expect(redo(h)).toBe(h);
  h = change(change(h, line(1, 2)), without(line(1, 2), 0));
  expect(h.now).toEqual(line(2));
  h = undo(h);
  expect(h.now).toEqual(line(1, 2));
  expect(redo(h).now).toEqual(line(2));
  h = change(h, line(1, 2, 3));
  expect(redo(h)).toBe(h);
  expect(undo(undo(h)).now).toEqual(line(1));
});

it("removing a point keeps the last one, and an outline of two is a line", () => {
  const points = box(0, 0, 1, 1);
  expect(without({ points, closed: true }, 1)).toEqual({
    points: [points[0], points[2], points[3]],
    closed: true,
  });
  expect(without({ points: points.slice(0, 3), closed: true }, 0).closed).toBe(false);
  expect(without({ points: points.slice(0, 1), closed: false }, 0).points).toHaveLength(1);
});

it("formats land in the units people use for it", () => {
  const metric = (m2: number) => formatArea(m2, kilometres);
  expect(metric(812.4)).toBe("812 m²");
  expect(metric(9999)).toBe("9999 m²");
  expect(metric(32_541)).toBe("3.25 ha");
  expect(metric(999_000)).toBe("99.9 ha");
  expect(metric(1_500_000)).toBe("1.5 km²");
  expect(metric(357_022e6)).toBe("357,022 km²");
  const imperial = (m2: number) => formatArea(m2, miles);
  expect(imperial(100)).toBe("1076 ft²");
  expect(imperial(4046.9)).toBe("1 ac");
  expect(imperial(32_541)).toBe("8.04 ac");
  expect(imperial(2.6e6)).toBe("1 mi²");
  expect(imperial(268_584e6)).toBe("103,701 mi²");
});
