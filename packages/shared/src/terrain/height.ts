import { stat } from "node:fs/promises";
import { PmTiles } from "./pmtiles.ts";
import { decodeWebpLossless, webpSize } from "./webp-lossless.ts";

/**
 * Ground heights from the terrain archive the map's hillshade, 3D relief and contour lines
 * use (data/tiles/terrain.pmtiles: Mapterhorn, Terrarium-encoded lossless WebP, z12 ≈ 12 m
 * per pixel; docs/data-sources/terrain.md). Replaces Valhalla's `/height` for the places
 * service's weather card and the transit service's hiking Stages, so the serve host needs no
 * elevation tiles of its own (route profiles come from the routing graph:
 * docs/decisions/0017-elevation-from-terrain.md).
 *
 * Bilinear between pixel centres within one tile (at a tile's edge the last pixel is used:
 * half a pixel, ~6 m). A tile is decoded down to the row a lookup needs (~10 ms CPU for a
 * whole 512 px tile), further down at least twice as far as before (a line's points walk
 * down a tile row by row: decoding it again for each would cost a whole tile per point),
 * and the last few tiles are kept (up to 1 MB each).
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

interface Tile {
  /** The tile file: decoded further when a lookup needs rows below the decoded ones. */
  bytes: Uint8Array;
  width: number;
  height: number;
  /** Heights of the first `rows` rows. */
  rows: number;
  heights: Float32Array;
}

/** Decodes the tile's top `rows` rows (a lookup needs those down to its own: half on average). */
function decode(t: Tile, rows: number): void {
  const img = decodeWebpLossless(t.bytes, rows);
  const heights = new Float32Array(img.argb.length);
  // Terrarium: (R × 256 + G + B / 256) − 32768
  img.argb.forEach((p, i) => {
    heights[i] = ((p >>> 16) & 0xff) * 256 + ((p >>> 8) & 0xff) + (p & 0xff) / 256 - 32768;
  });
  t.width = img.width;
  t.height = img.height;
  t.rows = img.rows;
  t.heights = heights;
}

export function terrainHeight(path: string, options: TerrainOptions = {}): TerrainHeight {
  const cacheTiles = options.cacheTiles ?? 16;
  const recheckMs = options.recheckMs ?? 60_000;
  let archive: Promise<PmTiles | undefined> | undefined;
  let identity = "";
  let checked = 0;
  const tiles = new Map<string, Promise<Tile | undefined>>();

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

  async function load(pm: PmTiles, z: number, x: number, y: number): Promise<Tile | undefined> {
    const bytes = await pm.tile(z, x, y);
    if (!bytes) return undefined;
    const { width, height } = webpSize(bytes);
    return { bytes, width, height, rows: 0, heights: new Float32Array(0) };
  }

  async function at(lon: number, lat: number): Promise<number | undefined> {
    const pm = await current();
    if (!pm || !(Math.abs(lat) < 85.05) || !(Math.abs(lon) <= 180)) return undefined;
    const z = Math.min(options.zoom ?? pm.header.maxZoom, pm.header.maxZoom);
    const n = 2 ** z;
    const fx = ((lon + 180) / 360) * n;
    const rad = (lat * Math.PI) / 180;
    const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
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
    const t = await tile;
    if (!t) return undefined;
    // pixel centres sit at (i + 0.5) / size
    const u = Math.min(t.width - 1, Math.max(0, (fx - x) * t.width - 0.5));
    const v = Math.min(t.height - 1, Math.max(0, (fy - y) * t.height - 0.5));
    const i = Math.max(0, Math.min(t.width - 2, Math.floor(u)));
    const j = Math.max(0, Math.min(t.height - 2, Math.floor(v)));
    if (t.rows < j + 2) decode(t, Math.max(j + 2, 2 * t.rows));
    const du = u - i;
    const dv = v - j;
    const h = (col: number, row: number) => t.heights[row * t.width + col] ?? 0;
    return (
      h(i, j) * (1 - du) * (1 - dv) +
      h(i + 1, j) * du * (1 - dv) +
      h(i, j + 1) * (1 - du) * dv +
      h(i + 1, j + 1) * du * dv
    );
  }

  return { at, close: reset };
}
