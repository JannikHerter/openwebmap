/**
 * Metres between the contour lines, [every line, the heavier ones with their height], from each
 * zoom on. On flat land the terrain archive is exact only next to multiples of 5 m
 * (apps/tiles/src/terrain.rs): other lines need new tiles.
 */
export const CONTOUR_STEPS: Record<number, [number, number]> = {
  11: [50, 250],
  12: [20, 100],
  13: [10, 50],
  14: [5, 25],
};
