import { type Feature, fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { PMTiles } from "pmtiles";
import { vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";

/** Kind 0: nothing in the way. Kind 1: houses 72° high all around. Kind 2: only trees that high. */
const HOUSES = btoa("\0".repeat(8) + "\xff".repeat(8) + "\0".repeat(8));
const TREES = btoa("\0".repeat(8) + "\xff".repeat(16));
export const SKY = {
  version: 1,
  levels: [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72],
  tiles: "sky-1a2b.pmtiles",
  solid: HOUSES,
  trees: TREES,
  bounds: [5.8, 50.3, 9.5, 52.6],
  credit: "Geobasis NRW (dl-de/zero-2-0); Elsewhere (CC BY 4.0)",
  credits: [
    { text: "Geobasis NRW (dl-de/zero-2-0)", tiles: ["266/169"] },
    { text: "Elsewhere (CC BY 4.0)", tiles: ["275/167"] },
  ],
};

/** Serves the archive SKY names, with these streets (in one tile). */
export function serveStreets(streets: { line: LngLat[]; kind: number }[]) {
  const answer = async (_z: number, x: number, y: number) => {
    const at = ([lon, lat]: LngLat) => [
      4096 * (((lon + 180) / 360) * 2 ** 14 - x),
      4096 * (((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 14 - y),
    ];
    const layer = new GeoJSONWrapper(
      streets.map(
        ({ line, kind }): Feature => ({
          type: 2,
          geometry: [line.map(at)] as never,
          tags: { c: kind, t: kind },
        }),
      ),
    );
    layer.name = "sky";
    return { data: fromVectorTileJs({ layers: { sky: layer } }) as never };
  };
  return vi.spyOn(PMTiles.prototype, "getZxy").mockImplementation(async function (
    this: PMTiles,
    ...[z, x, y]
  ) {
    return this.source.getKey().endsWith(SKY.tiles) ? answer(z, x, y) : undefined;
  });
}
