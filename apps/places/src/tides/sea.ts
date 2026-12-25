import { gunzipSync } from "node:zlib";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { PmTiles } from "@openwebmap/shared/terrain/pmtiles";
import { decodeTile, type Feature } from "../preview/mvt.ts";

/**
 * Whether a place lies on the open sea, from the basemap's water areas (`ocean`: outside OSM's
 * coastline). A station's tide says nothing about the lake behind the dyke: the IJsselmeer and
 * the Grevelingen lie a few hundred metres from tidal water and have no tide. So the water
 * nearest to the place has to be the sea itself. Harbour basins and rivers drawn as areas of their
 * own don't count either, tidal or not: the map can't say which of them a lock closes.
 */

/** A beach's point may lie this far above the high water line. */
export const MAX_FROM_SEA_M = 300;

/** Detailed enough for a dyke, and one to four small tiles. (apps/tiles/keep.json keeps their water for this.) */
export const SEA_ZOOM = 13;

export type TileSource = (z: number, x: number, y: number) => Promise<Uint8Array | undefined>;

/** Metres from the point to the area (0: inside), in the tile's units times `scale`. */
function distanceTo(area: Feature, x: number, y: number, scale: number): number {
  let inside = false;
  let best = Number.POSITIVE_INFINITY;
  for (const ring of area.geometry)
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1] as [number, number];
      const [bx, by] = ring[i] as [number, number];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      const [dx, dy] = [bx - ax, by - ay];
      const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
      const t = Math.max(0, Math.min(1, along));
      best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y));
    }
  return inside ? 0 : best * scale;
}

export async function onTheSea(tile: TileSource, lon: number, lat: number): Promise<boolean> {
  const n = 2 ** SEA_ZOOM;
  const rad = (lat * Math.PI) / 180;
  const px = ((lon + 180) / 360) * n;
  const py = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n;
  const tileM = (2 * Math.PI * EARTH_RADIUS_M * Math.cos(rad)) / n;
  const reach = MAX_FROM_SEA_M / tileM;
  const jobs: Array<Promise<{ tx: number; ty: number; bytes: Uint8Array | undefined }>> = [];
  for (let ty = Math.floor(py - reach); ty <= Math.floor(py + reach); ty++)
    for (let tx = Math.floor(px - reach); tx <= Math.floor(px + reach); tx++)
      jobs.push(tile(SEA_ZOOM, tx, ty).then((bytes) => ({ tx, ty, bytes })));
  let sea = Number.POSITIVE_INFINITY;
  let other = Number.POSITIVE_INFINITY;
  for (const { tx, ty, bytes } of await Promise.all(jobs)) {
    if (!bytes) continue;
    for (const layer of decodeTile(bytes, new Set(["water"])))
      for (const f of layer.features) {
        if (f.type !== 3) continue;
        const { extent } = layer;
        const d = distanceTo(f, (px - tx) * extent, (py - ty) * extent, tileM / extent);
        if (f.props.kind === "ocean") sea = Math.min(sea, d);
        else other = Math.min(other, d);
      }
  }
  return sea <= MAX_FROM_SEA_M && sea <= other;
}

/** `onTheSea` with the archive the map has, opened anew: an update replaces the file. */
export const seaFrom = (basemap: string) => async (lon: number, lat: number) => {
  const archive = await PmTiles.open(basemap);
  try {
    return await onTheSea(
      async (z, x, y) => {
        const bytes = await archive.tile(z, x, y);
        return bytes?.[0] === 0x1f ? gunzipSync(bytes) : bytes;
      },
      lon,
      lat,
    );
  } finally {
    await archive.close();
  }
};
