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
 * How far the camera may go on a desktop: the region with a small margin (a Flensburg →
 * Konstanz route fits; beyond the region the map is empty). Phones: PHONE_CAMERA_BOUNDS.
 */
export const CAMERA_BOUNDS: Corners = [
  [REGION_BOUNDS[0][0] - 1, REGION_BOUNDS[0][1] - 1],
  [REGION_BOUNDS[1][0] + 1, REGION_BOUNDS[1][1] + 1],
];

/**
 * On a phone the sheet covers the lower half: a fitted Flensburg → Konstanz trip has its
 * map centre near the Alps and the screen's lower edge at about 33° N, under the sheet.
 */
const [west, south, east, north] = REGION_BOX;
export const PHONE_CAMERA_BOUNDS: Corners = [
  [Math.min(-20, west - (east - west)), Math.max(-85, Math.min(25, south - (north - south)))],
  [Math.max(35, east + (east - west)), Math.min(85, Math.max(70, north + (north - south)))],
];

/** The countries themselves: the first view of a new visitor. */
export const COUNTRIES_BOUNDS = corners(INITIAL_BOX);
