import { describe, expect, it } from "vitest";
import { decodePolyline } from "../../packages/shared/src/polyline.ts";
import { chain, type Point, routeOf } from "./hiking-routes.ts";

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
