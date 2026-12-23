import { REGION_BOX, REGION_CODES } from "@openwebmap/shared/region";

/** TILES_BBOX in scripts/data/regions.sh. Elsewhere isn't ours to proxy, keep or pass on. */
const [west, south, east, north] = REGION_BOX;
export const REGION = { west, south, east, north };

/** ISO codes in lower case: the countries with roads, places and addresses. */
export const servedCountries = (): readonly string[] => REGION_CODES;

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
