import { aroundRegion } from "../../../packages/shared/src/served-region.ts";
import { servedRegion } from "./lib/servedRegion.ts";

type Corners = [[number, number], [number, number]];

/**
 * The full-detail map's rectangle, without the islands far from it (`regionBoxes`). Outside them
 * there are only the world's overview tiles.
 */
export function regionBounds(): Corners {
  const [w, s, e, n] = servedRegion().bounds;
  return [
    [w, s],
    [e, n],
  ];
}

/**
 * Desktop browsing allows a small margin around the map. Directions and globe
 * views lift the camera bounds so the whole trip or globe can fit.
 */
export function desktopCameraBounds(): Corners {
  const [w, s, e, n] = aroundRegion(servedRegion());
  return [
    [w - 1, s - 1],
    [e + 1, n + 1],
  ];
}

/** On phones the sheet covers the lower half of the screen. Allow room for
 * the map to extend under it, including when returning from directions. */
export function phoneCameraBounds(): Corners {
  const [w, s, e, n] = servedRegion().bounds;
  const [west, south, east, north] = aroundRegion(servedRegion());
  return [
    [Math.min(-20, w - (e - w), west), Math.max(-85, Math.min(25, s - (n - s), south))],
    [Math.max(35, e + (e - w), east), Math.min(85, Math.max(70, n + (n - s), north))],
  ];
}
