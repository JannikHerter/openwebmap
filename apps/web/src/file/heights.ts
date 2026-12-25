import { TerrainTile, tilePosition } from "@openwebmap/shared/terrain/tile";
import type { LngLat } from "../lib/geo.ts";
import { pmtilesTile } from "../map/pmtiles.ts";

/** The archive's finest tiles (~12 m a pixel), and the coarsest that still say something. */
const ZOOM = 12;
const MIN_ZOOM = 6;
/** So many tiles are read at most (~100 kB each): a long track takes coarser ones. */
export const MAX_TILES = 40;
const AT_ONCE = 6;

/** The points of a line by the tile they are in ("z/x/y"). */
function byTile(points: LngLat[], which: Iterable<number>, zoom: number): Map<string, number[]> {
  const tiles = new Map<string, number[]>();
  const n = 2 ** zoom;
  for (const i of which) {
    const [lon, lat] = points[i] as LngLat;
    const { x, y } = tilePosition(lon, lat, zoom);
    const row = Math.floor(y);
    // (the tiles end at 85°, and begin again at 180°)
    if (!(row >= 0 && row < n)) continue;
    const key = `${zoom}/${((Math.floor(x) % n) + n) % n}/${row}`;
    const there = tiles.get(key);
    if (there) there.push(i);
    else tiles.set(key, [i]);
  }
  return tiles;
}

/**
 * The height of our terrain at each point in metres, NaN where it has none. Reads the tiles that
 * the map's relief is made of, and nothing else: the server is told no track. Throws when it can't
 * be reached.
 */
export async function terrainHeights(points: LngLat[], signal: AbortSignal): Promise<number[]> {
  const heights = points.map(() => Number.NaN);
  let zoom = ZOOM;
  let tiles = byTile(points, points.keys(), zoom);
  while (tiles.size > MAX_TILES && zoom > MIN_ZOOM) tiles = byTile(points, points.keys(), --zoom);

  const read = async (key: string, which: number[]): Promise<void> => {
    signal.throwIfAborted();
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const url = `pmtiles://${location.origin}/tiles/terrain.pmtiles/${key}`;
    try {
      const { data } = await pmtilesTile({ url, type: "arrayBuffer" }, abort);
      if (!(data instanceof Uint8Array) || !data.length) return;
      const tile = new TerrainTile(data);
      const z = Number(key.split("/")[0]);
      // (from the top down, as the tile is decoded)
      const places = which.map((i) => ({ i, ...tilePosition(...(points[i] as LngLat), z) }));
      for (const { i, x, y } of places) heights[i] = tile.at(x - Math.floor(x), y - Math.floor(y));
    } catch (error) {
      const z = Number(key.split("/")[0]);
      // left out there because the coarser tile says the same (coarserInstead)
      if ((error as { status?: number }).status !== 404 || z <= MIN_ZOOM) throw error;
      for (const [parent, some] of byTile(points, which, z - 1)) await read(parent, some);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
  const queue = [...tiles];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await read(...next);
    }),
  );
  return heights;
}
