/**
 * Our region: TILES_BBOX in scripts/data/regions.sh (DE, NL, BE, LU, AT, CH, LI; the web app's
 * REGION_BOUNDS). Elsewhere isn't ours to proxy, keep or pass on.
 */
export const REGION = { west: 2.5, south: 45.8, east: 17.2, north: 55.1 };

/** The region with `margin` degrees around it (places just across the box's edge). */
export function regionWithMargin(margin: number) {
  // in hundredths: the box goes into URLs (45.6, not 45.599999999999994)
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    west: r(REGION.west - margin),
    south: r(REGION.south - margin),
    east: r(REGION.east + margin),
    north: r(REGION.north + margin),
  };
}
