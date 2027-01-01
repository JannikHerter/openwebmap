import { describe, expect, it } from "vitest";
import { planArea } from "./manageAreas.ts";
import { type Bbox, countTiles, rangeKey, tileRange } from "./offline.ts";

const koeln: Bbox = [6.9, 50.9, 7.0, 50.97];

describe("tileRange", () => {
  it("covers the whole world in one tile at zoom 0", () => {
    expect(tileRange([-180, -85, 180, 85], 0)).toEqual({ minX: 0, maxX: 0, minY: 0, maxY: 0 });
  });
  it("finds the known tile of Köln at zoom 10", () => {
    const r = tileRange([6.9583, 50.9413, 6.9583, 50.9413], 10);
    expect([r.minX, r.minY]).toEqual([531, 343]);
  });
  it("orders north to south", () => {
    const r = tileRange(koeln, 14);
    expect(r.minY).toBeLessThanOrEqual(r.maxY);
    expect(r.minX).toBeLessThanOrEqual(r.maxX);
  });
});

describe("countTiles", () => {
  it("adds up the levels", () => {
    const z10 = countTiles(koeln, 10, 10);
    expect(z10).toBeGreaterThanOrEqual(1);
    expect(countTiles(koeln, 10, 11)).toBeGreaterThan(z10);
  });
});

describe("planArea", () => {
  it("saves more detail than the current zoom, up to the basemap's", () => {
    const plan = planArea(koeln, 13);
    expect(plan.minZoom).toBe(8);
    expect(plan.maxZoom).toBe(15);
  });
  it("drops detail until a large view fits", () => {
    const plan = planArea([3.3, 47.2, 15, 55], 7);
    expect(plan.tiles).toBeLessThanOrEqual(4000);
    expect(plan.maxZoom).toBeLessThanOrEqual(10);
  });
});

describe("rangeKey", () => {
  it("is the key the service worker looks up", () => {
    expect(rangeKey("/tiles/basemap.pmtiles", "bytes=0-16383")).toBe(
      "/tiles/basemap.pmtiles?owm-range=bytes%3D0-16383",
    );
  });
});
