import { readFileSync } from "node:fs";
import {
  aroundRegion,
  BUILT_IN_REGION,
  inRegion as isIn,
  parseRegion,
  regionBoxes,
  type ServedRegion,
  sameRegion,
} from "@openwebmap/shared/served-region";

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

let served = BUILT_IN_REGION;
const listeners: Array<() => void> = [];

/** `changed` is called whenever the region is another one than before. */
export function onRegionChange(changed: () => void): void {
  listeners.push(changed);
}

/** The large box of our detailed map, without the islands far from it (`inRegion` has them). */
export function region(): Bounds {
  const [west, south, east, north] = served.bounds;
  return { west, south, east, north };
}

/** The region as it is now, to compare with later or to ask about once it has changed. */
export const servedRegion = (): ServedRegion => served;

/** ISO codes in lower case: the countries with roads, places and addresses. */
export const servedCountries = (): readonly string[] => served.countries;

/**
 * Whether our detailed map is at a point, or at most `margin` degrees away (places just across a
 * box's edge). Elsewhere isn't ours to proxy, keep or pass on.
 */
export const inRegion = (lat: number, lon: number, margin = 0, of = served): boolean =>
  isIn(of, lon, lat, margin);

/** Whether an area touches our detailed map. */
export const touchesRegion = (b: Bounds): boolean =>
  regionBoxes(served).some(
    ([west, south, east, north]) =>
      b.east > west && b.west < east && b.south < north && b.north > south,
  );

/** One box around the region and its islands with `margin` degrees more. Most of what the islands
 * add is sea: what comes from it still has to pass `inRegion`. */
export function regionWithMargin(margin: number): Bounds {
  const [west, south, east, north] = aroundRegion(served);
  // in hundredths: the box goes into URLs (45.6, not 45.599999999999994)
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    west: r(west - margin),
    south: r(south - margin),
    east: r(east + margin),
    north: r(north + margin),
  };
}

export const inBounds = (b: Bounds, lat: number, lon: number) =>
  lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north;

export function setRegion(region: ServedRegion): void {
  if (sameRegion(region, served)) return;
  served = region;
  for (const changed of listeners) changed();
}

/**
 * Takes the region from the file the tiles come with (region_json in scripts/data/regions.sh),
 * now and every 10 minutes: a data build can add countries while the service runs. Without the
 * file (older tiles) the region this service was built with counts.
 */
export function watchRegion(file: string, log: (msg: string) => void): void {
  const read = () => {
    let next: ServedRegion | undefined;
    try {
      next = parseRegion(JSON.parse(readFileSync(file, "utf8")));
      if (!next) throw new Error("not a region");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        // half a file or a wrong one: what we know stays
        log(`region: ${file}: ${(err as Error).message}`);
        return;
      }
      next = BUILT_IN_REGION;
    }
    if (sameRegion(next, served)) return;
    setRegion(next);
    log(`region: ${served.countries.join(" ")}, ${regionBoxes(served).join("; ")}`);
  };
  read();
  setInterval(read, 600_000).unref();
}
