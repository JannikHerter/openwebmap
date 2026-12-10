import type { Map as MapLibreMap } from "maplibre-gl";
import { IMAGERY_SOURCE } from "./style.ts";

/** Waits before each new try. The places service pauses a failing publisher for a minute. */
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
/** After this long a tile that gave up may try again when it comes back into view. */
const FORGET_AFTER_MS = 5 * 60_000;

/** How long to wait after the n-th failure (from 1), or undefined to give up. */
export function retryDelayMs(failures: number): number | undefined {
  return RETRY_DELAYS_MS[failures - 1];
}

interface TileError {
  sourceId?: string;
  error?: { status?: number };
  tile?: { tileID: { canonical: { x: number; y: number; z: number } } };
}

/**
 * MapLibre never retries a failed tile, so a publisher that is busy for a moment (503 from
 * the places service) would leave dark squares in the aerial photo until the map moves.
 */
export function retryBusyImagery(map: MapLibreMap): void {
  const failures = new Map<string, { count: number; at: number }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  map.on("error", (event) => {
    const { sourceId, error, tile } = event as unknown as TileError;
    if (sourceId !== IMAGERY_SOURCE || error?.status !== 503 || !tile) return;
    const { x, y, z } = tile.tileID.canonical;
    const key = `${z}/${x}/${y}`;
    const now = Date.now();
    const seen = failures.get(key);
    const count = seen && now - seen.at < FORGET_AFTER_MS ? seen.count + 1 : 1;
    failures.set(key, { count, at: now });
    const delay = retryDelayMs(count);
    if (delay === undefined) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      reloadFailedTile(map, x, y, z);
    }, delay);
    timers.add(timer);
  });

  map.on("remove", () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
}

/**
 * Loads a failed tile again. Not with `map.refreshTiles()`: it marks a failed tile "expired",
 * which MapLibre counts as drawable, and drawing it without an image threw "Cannot read
 * properties of undefined (reading 'bind')" in every frame until the new try answered
 * (maplibre/maplibre-gl-js#8612, still in 6.21). The tile reloads as "loading" instead,
 * like MapLibre's own reload of a changed source does with failed tiles.
 */
function reloadFailedTile(map: MapLibreMap, x: number, y: number, z: number): void {
  // the satellite layer may have been switched off in the meantime
  const tiles = map.style.tileManagers[IMAGERY_SOURCE];
  if (!tiles) return;
  for (const id of tiles.getIds()) {
    const tile = tiles.getTileByID(id);
    const at = tile?.tileID.canonical;
    // a tile that loaded in the meantime (the map moved) needs nothing
    if (tile?.state === "errored" && at?.x === x && at.y === y && at.z === z) {
      void tiles._reloadTile(id, "loading");
    }
  }
}
