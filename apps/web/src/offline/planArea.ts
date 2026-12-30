import { type AreaPlan, BASEMAP_MAX_ZOOM, type Bbox, countTiles, MAX_TILES } from "./offline.ts";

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
