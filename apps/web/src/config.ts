// CI measures the style from a bare checkout without workspace links.
import { INITIAL_BOX, REGION_BOX } from "../../../packages/shared/src/region.ts";

type Corners = [[number, number], [number, number]];

function corners([w, s, e, n]: readonly [number, number, number, number]): Corners {
  return [
    [w, s],
    [e, n],
  ];
}

/** Full-detail map and route coverage rectangle from scripts/data/regions.sh. */
export const REGION_BOUNDS = corners(REGION_BOX);

/**
 * Desktop browsing allows a small margin around the map. Directions and globe
 * views lift the camera bounds so the whole trip or globe can fit.
 */
export const CAMERA_BOUNDS: Corners = [
  [REGION_BOUNDS[0][0] - 1, REGION_BOUNDS[0][1] - 1],
  [REGION_BOUNDS[1][0] + 1, REGION_BOUNDS[1][1] + 1],
];

const [west, south, east, north] = REGION_BOX;
/** On phones the sheet covers the lower half of the screen. Allow room for
 * the map to extend under it, including when returning from directions. */
export const PHONE_CAMERA_BOUNDS: Corners = [
  [Math.min(-20, west - (east - west)), Math.max(-85, Math.min(25, south - (north - south)))],
  [Math.max(35, east + (east - west)), Math.min(85, Math.max(70, north + (north - south)))],
];

/** The countries themselves: the first view of a new visitor. */
export const COUNTRIES_BOUNDS = corners(INITIAL_BOX);
