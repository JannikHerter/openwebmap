import { describe, expect, it } from "vitest";
import { freeLabel, nearestSite } from "./parking.ts";

const site = (id: string, lngLat: [number, number], free?: number) => ({
  id,
  name: id,
  lngLat,
  source: "rdw" as const,
  ...(free !== undefined ? { free, capacity: 300 } : {}),
});

describe("parking", () => {
  it("matches an OSM car park to the nearest feed site, within reach", () => {
    const sites = [site("a", [6.57, 53.219]), site("b", [6.571, 53.2192])];
    expect(nearestSite(sites, [6.5711, 53.2192])?.id).toBe("b");
    expect(nearestSite(sites, [6.6, 53.3])).toBeUndefined();
  });
  it("says full when the operator does, even if it counts spaces", () => {
    expect(freeLabel({ ...site("a", [0, 0], 12), full: true })).toEqual({ free: 0, total: 300 });
    expect(freeLabel(site("a", [0, 0]))).toBeUndefined();
  });
});
