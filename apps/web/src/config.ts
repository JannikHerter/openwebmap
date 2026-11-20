/**
 * Region the deployment has data for. Keep in sync with TILES_BBOX in
 * scripts/data/regions.sh (basemap extract) — outside it there are no map tiles.
 */
export const REGION_BOUNDS: [[number, number], [number, number]] = [
  [2.5, 47.2], // west, south
  [15.1, 55.1], // east, north
];
