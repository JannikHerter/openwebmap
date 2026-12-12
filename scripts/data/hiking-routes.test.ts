import { describe, expect, it } from "vitest";
import { decodePolyline } from "../../packages/shared/src/polyline.ts";
import { chain, lengthOf, type Point, routeOf } from "./hiking-routes.ts";

/** A straight piece eastwards along 50° N, `fromKm` to `toKm` from 7° E. */
const KM_LON = 1 / (111.32 * Math.cos((50 * Math.PI) / 180));
const piece = (fromKm: number, toKm: number): Point[] => {
  const out: Point[] = [];
  for (let km = fromKm; km <= toKm + 1e-9; km += 0.5) out.push([7 + km * KM_LON, 50]);
  return out;
};

describe("chain", () => {
  it("joins a relation's pieces end to end, turned round where needed, from the longest", () => {
    const line = chain([piece(4, 6), [...piece(0, 4)].reverse(), piece(6.2, 9.2)]);
    // (in whichever direction the longest piece runs)
    const ends = [line[0]?.[0] ?? 0, line[line.length - 1]?.[0] ?? 0].sort();
    expect(ends[0]).toBeCloseTo(7, 6);
    expect(ends[1]).toBeCloseTo(7 + 9.2 * KM_LON, 6);
  });
  it("goes on straight at a junction: a longer spur doesn't cut the rest of the route off", () => {
    // 10 km in 2 km ways; at km 4 a 3 km spur north, longer than the way going on
    const spur: Point[] = [0, 1, 2, 3].map((km) => [7 + 4 * KM_LON, 50 + km / 111.2]);
    const ways = [piece(0, 2), piece(2, 4), piece(4, 6), piece(6, 8), piece(8, 10)];
    const line = chain([...ways, spur]);
    expect(lengthOf(line)).toBeCloseTo(10_000, -2);
    expect(line.every((p) => p[1] === 50)).toBe(true);
  });
  // Known limits of keeping the longest chain (docs/data-sources/transit.md#hikes): rules that
  // fix these made as many of the region's real routes worse as better. `it.fails` until then.
  it.fails("doesn't take a spur longer than the arm it cuts off", () => {
    // 10 km in 2 km ways; at km 2 a 3 km spur north: km 10 → km 2 → up the spur is 11 km
    const spur: Point[] = [0, 1, 2, 3].map((km) => [7 + 2 * KM_LON, 50 + km / 111.2]);
    const ways = [piece(0, 2), piece(2, 4), piece(4, 6), piece(6, 8), piece(8, 10)];
    expect(lengthOf(chain([...ways, spur]))).toBeCloseTo(10_000, -2);
  });
  it.fails("doesn't walk a variant back to the junction it left, cutting the route off", () => {
    // Z–A–B–D along 50° N (km 0, 1, 4, 6), a 5.4 km variant A~B bulging north
    const north = (km: number) => 50 + km / 111.2;
    const variant: Point[] = [
      [7 + 1 * KM_LON, 50],
      [7 + 1.5 * KM_LON, north(0.5)],
      [7 + 1.5 * KM_LON, north(1.5)],
      [7 + 3.5 * KM_LON, north(1.5)],
      [7 + 3.5 * KM_LON, north(0.5)],
      [7 + 4 * KM_LON, 50],
    ];
    const line = chain([piece(0, 1), piece(1, 4), piece(4, 6), variant]);
    expect(lengthOf(line)).toBeCloseTo(6_000, -2);
  });
  it("leaves out a piece that doesn't join (a spur, a variant far off)", () => {
    const far = piece(20, 25);
    expect(chain([piece(0, 6), far]).at(-1)?.[0]).toBeCloseTo(7 + 6 * KM_LON, 6);
  });
});

describe("routeOf", () => {
  const feature = (properties: Record<string, unknown>, parts: Point[][]) => ({
    properties,
    geometry: { type: "MultiLineString", coordinates: parts },
  });
  it("makes a hiking route one encoded line with its name, ref and network", () => {
    const route = routeOf(
      feature({ osm_id: 123, route: "hiking", name: "Höhenweg", ref: "HW", network: "rwn" }, [
        piece(0, 6),
        piece(6, 12),
      ]),
    );
    expect(route).toMatchObject({ id: "r123", name: "Höhenweg", ref: "HW", network: "rwn" });
    expect(route?.lengthM).toBeCloseTo(12_000, -2);
    // straight: simplified to its ends
    expect(decodePolyline(route?.line ?? "", 5)).toHaveLength(2);
  });
  it("leaves out cycle routes, short walks and routes without name or ref", () => {
    expect(
      routeOf(feature({ osm_id: 1, route: "bicycle", name: "R" }, [piece(0, 12)])),
    ).toBeUndefined();
    expect(
      routeOf(feature({ osm_id: 1, route: "hiking", name: "R" }, [piece(0, 3)])),
    ).toBeUndefined();
    expect(routeOf(feature({ osm_id: 1, route: "foot" }, [piece(0, 12)]))).toBeUndefined();
    expect(routeOf(feature({ osm_id: 1, route: "foot", ref: "X1" }, [piece(0, 12)]))?.name).toBe(
      "X1",
    );
  });
});
