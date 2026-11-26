/**
 * Region the deployment has data for. Keep in sync with TILES_BBOX in
 * scripts/data/regions.sh (basemap extract) — outside it there are no map tiles.
 */
export const REGION_BOUNDS: [[number, number], [number, number]] = [
  [2.5, 47.2], // west, south
  [15.1, 55.1], // east, north
];

/**
 * How far the camera may go: the region with a margin. On a phone the bottom sheet covers
 * half the map, so fitting Berlin → München puts the map's lower edge far south of the
 * region; the region itself would block that fit. Beyond the region the map is empty.
 */
export const CAMERA_BOUNDS: [[number, number], [number, number]] = [
  [REGION_BOUNDS[0][0] - 4, REGION_BOUNDS[0][1] - 4],
  [REGION_BOUNDS[1][0] + 4, REGION_BOUNDS[1][1] + 4],
];

/**
 * On a phone the sheet covers the lower half: a fitted Flensburg → Konstanz trip has its
 * map centre near the Alps and the screen's lower edge at about 33° N, under the sheet.
 */
export const PHONE_CAMERA_BOUNDS: [[number, number], [number, number]] = [
  [-20, 25],
  [35, 70],
];

/** The four countries themselves: the first view of a new visitor. */
export const COUNTRIES_BOUNDS: [[number, number], [number, number]] = [
  [2.54, 49.45],
  [15.04, 55.06],
];
