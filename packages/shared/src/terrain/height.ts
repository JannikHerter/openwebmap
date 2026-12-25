import { stat } from "node:fs/promises";
import { PmTiles } from "./pmtiles.ts";
import { TerrainTile, tilePosition } from "./tile.ts";

/**
 * Ground heights from the terrain archive the map's hillshade, 3D relief and contour lines
 * use (data/tiles/terrain.pmtiles: Mapterhorn, Terrarium-encoded lossless WebP, z12 ≈ 12 m
 * per pixel; docs/data-sources/terrain.md). Replaces Valhalla's `/height` for the places
 * service's weather card and the transit service's hiking Stages, so the serve host needs no
 * elevation tiles of its own (route profiles come from the routing graph:
 * docs/decisions/0017-elevation-from-terrain.md).
 *
 * The last few tiles (tile.ts) are kept (up to 1 MB each).
 * A replaced archive (a terrain update renames a new file into place) is noticed within a
 * minute and reopened.
 */

export interface TerrainOptions {
  /** The zoom to read; the archive's maximum by default. */
  zoom?: number;
  /** Decoded tiles to keep. */
  cacheTiles?: number;
  /** How often to look whether the file was replaced (ms). */
  recheckMs?: number;
}

export interface TerrainHeight {
  /** Metres above sea level, or undefined outside the archive (or without one). */
  at(lon: number, lat: number): Promise<number | undefined>;
  close(): Promise<void>;
}

export function terrainHeight(path: string, options: TerrainOptions = {}): TerrainHeight {
  const cacheTiles = options.cacheTiles ?? 16;
  const recheckMs = options.recheckMs ?? 60_000;
  let archive: Promise<PmTiles | undefined> | undefined;
  let identity = "";
  let checked = 0;
  const tiles = new Map<string, Promise<TerrainTile | undefined>>();

  const reset = async () => {
    const old = archive;
    archive = undefined;
    tiles.clear();
    await (await old?.catch(() => undefined))?.close();
  };

  /** The open archive; reopened when the file at `path` changed, undefined when there is none. */
  async function current(): Promise<PmTiles | undefined> {
    const now = Date.now();
    if (archive && now - checked < recheckMs) return archive;
    checked = now;
    const s = await stat(path).catch(() => undefined);
    const id = s ? `${s.ino}:${s.size}:${s.mtimeMs}` : "";
    if (id !== identity) {
      await reset();
      identity = id;
    }
    if (!s) return undefined;
    archive ??= PmTiles.open(path).catch((err: Error) => {
      console.warn(`${new Date().toISOString()} terrain ${path}: ${err.message}`);
      return undefined;
    });
    return archive;
  }

  async function load(pm: PmTiles, z: number, x: number, y: number) {
    const bytes = await pm.tile(z, x, y);
    return bytes && new TerrainTile(bytes);
  }

  async function at(lon: number, lat: number): Promise<number | undefined> {
    const pm = await current();
    if (!pm || !(Math.abs(lat) < 85.05) || !(Math.abs(lon) <= 180)) return undefined;
    const z = Math.min(options.zoom ?? pm.header.maxZoom, pm.header.maxZoom);
    const n = 2 ** z;
    const { x: fx, y: fy } = tilePosition(lon, lat, z);
    const x = Math.min(n - 1, Math.floor(fx));
    const y = Math.min(n - 1, Math.floor(fy));
    const key = `${z}/${x}/${y}`;
    let tile = tiles.get(key);
    if (tile)
      tiles.delete(key); // to the end: most recently used
    else {
      tile = load(pm, z, x, y);
      tile.catch(() => tiles.delete(key));
    }
    tiles.set(key, tile);
    while (tiles.size > cacheTiles) tiles.delete(tiles.keys().next().value as string);
    return (await tile)?.at(fx - x, fy - y);
  }

  return { at, close: reset };
}
