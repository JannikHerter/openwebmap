import { writeStored } from "../lib/storage.ts";
import {
  type AreaPlan,
  areasKey,
  BASEMAP_MAX_ZOOM,
  type Bbox,
  cacheName,
  countTiles,
  MAX_TILES,
  readAreas,
} from "./offline.ts";

/** How far out a saved area stays usable. */
const ZOOM_OUT_LEVELS = 5;
const ZOOM_IN_LEVELS = 3;

/** The most detail that fits the limit for this view. */
export function planArea(bbox: Bbox, zoom: number): AreaPlan {
  const current = Math.min(BASEMAP_MAX_ZOOM, Math.max(0, Math.floor(zoom)));
  const minZoom = Math.max(0, current - ZOOM_OUT_LEVELS);
  let maxZoom = Math.min(BASEMAP_MAX_ZOOM, current + ZOOM_IN_LEVELS);
  while (maxZoom > minZoom && countTiles(bbox, minZoom, maxZoom) > MAX_TILES) maxZoom -= 1;
  return { minZoom, maxZoom, tiles: countTiles(bbox, minZoom, maxZoom) };
}

/** Only the local label changes. Keep the latest download metadata and cache identity. */
export function renameArea(id: string, label: string): boolean {
  const areas = readAreas();
  const area = areas.find((a) => a.id === id);
  if (!area) return false;
  const original = area.originalName ?? area.name;
  const { originalName: _original, ...renamed } = area;
  renamed.name = label.trim() || original;
  // Storage may be full or disabled. Leave the editor open if the name didn't stick.
  return writeStored(
    areasKey,
    areas.map((a) => {
      if (a !== area) return a;
      return renamed.name === original ? renamed : { ...renamed, originalName: original };
    }),
  );
}

export async function deleteArea(id: string): Promise<void> {
  const areas = readAreas();
  const area = areas.find((a) => a.id === id);
  if (!area) return;
  writeStored(
    areasKey,
    areas.filter((a) => a.id !== id),
  );
  await caches.delete(cacheName(area.cacheId ?? id));
}
