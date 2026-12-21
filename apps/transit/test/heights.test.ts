import type { TerrainHeight } from "@openwebmap/shared/terrain";
import { describe, expect, it } from "vitest";
import type { LatLon } from "../src/geo.ts";
import { groundHeights } from "../src/heights.ts";
import { FakeValhalla } from "./fakes.ts";

/** Terrain north of 47°: height = lat × 10 (a line of points one after another). */
function terrain(log: string[] = []): TerrainHeight {
  return {
    async at(_lon, lat) {
      log.push(`at ${lat}`);
      await new Promise((r) => setTimeout(r, 1));
      return lat >= 47 ? lat * 10 : undefined;
    },
    async close() {},
  };
}

class NullValhalla extends FakeValhalla {
  asked: LatLon[][] = [];
  answer: (p: LatLon) => number | undefined = () => undefined;
  override async heights(points: LatLon[]) {
    this.asked.push(points);
    return points.map(this.answer);
  }
}

const p = (lat: number): LatLon => ({ lat, lon: 8 });

describe("groundHeights", () => {
  it("takes the terrain's heights, Valhalla not asked", async () => {
    const valhalla = new NullValhalla([]);
    expect(await groundHeights(terrain(), valhalla)([p(47), p(48)])).toEqual([470, 480]);
    expect(valhalla.asked).toEqual([]);
  });

  it("asks Valhalla for the points outside the terrain only, in their places", async () => {
    const valhalla = new NullValhalla([]);
    valhalla.answer = (q) => q.lat * 100;
    const log: string[] = [];
    const heights = await groundHeights(terrain(log), valhalla)([p(46), p(47), p(45)]);
    // Decode down to the southernmost row first. The fallback and result keep trail order.
    expect(log).toEqual(["at 45", "at 46", "at 47"]);
    expect(heights).toEqual([4600, 470, 4500]);
    expect(valhalla.asked).toEqual([[p(46), p(45)]]);
  });

  it("leaves a height undefined where neither has one (Valhalla without elevation tiles)", async () => {
    const heights = await groundHeights(terrain(), new NullValhalla([]))([p(46), p(47)]);
    expect(heights).toEqual([undefined, 470]);
  });

  it("looks up one line after the other, not interleaved (the tiles it keeps)", async () => {
    const log: string[] = [];
    const heightsOf = groundHeights(terrain(log), new NullValhalla([]));
    await Promise.all([heightsOf([p(47), p(48)]), heightsOf([p(50), p(51)])]);
    expect(log).toEqual(["at 47", "at 48", "at 50", "at 51"]);
  });

  it("goes on with the next line after one failed", async () => {
    const valhalla = new NullValhalla([]);
    valhalla.answer = () => {
      throw new Error("valhalla down");
    };
    const heightsOf = groundHeights(terrain(), valhalla);
    const failed = heightsOf([p(46)]);
    const next = heightsOf([p(47)]);
    await expect(failed).rejects.toThrow("valhalla down");
    expect(await next).toEqual([470]);
  });
});
