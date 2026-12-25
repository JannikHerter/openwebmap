import { REGION_BOX, REGION_CODES, ROAD_ROUTE_LIMIT_M } from "./region.ts";

/**
 * What the server has data for: `/tiles/region.json`, written with the tiles (`region_json` in
 * scripts/data/regions.sh), so a server can add countries without an update of the apps. Until
 * it is there (the first start, an older server), the values the app was built with count.
 */
export interface ServedRegion {
  /** ISO codes in lower case: the countries with roads, places and addresses. */
  countries: readonly string[];
  /** West, south, east, north: where the detailed map is. It has more than the countries. */
  bounds: readonly [number, number, number, number];
  /** The longest car trip the router accepts: the sum of the straight lines between the stops. */
  roadLimitM: number;
  /** The day of the map's data, YYYY-MM-DD; an older server may not say it. */
  mapDate?: string;
}

export const REGION_PATH = "/tiles/region.json";

export const BUILT_IN_REGION: ServedRegion = {
  countries: REGION_CODES,
  bounds: REGION_BOX,
  roadLimitM: ROAD_ROUTE_LIMIT_M,
};

/** The file's content, if it makes sense. Fields it has beyond these are for later versions. */
export function parseRegion(json: unknown): ServedRegion | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  const { countries, bounds, roadLimitM, version, mapDate } = json as Record<string, unknown>;
  if (
    !Array.isArray(countries) ||
    !countries.length ||
    !countries.every((c) => typeof c === "string" && /^[a-z]{2}$/.test(c)) ||
    !Array.isArray(bounds) ||
    bounds.length !== 4 ||
    !bounds.every((x) => typeof x === "number" && Number.isFinite(x)) ||
    typeof roadLimitM !== "number" ||
    !(roadLimitM > 0 && Number.isFinite(roadLimitM))
  )
    return undefined;
  const [w, s, e, n] = bounds as [number, number, number, number];
  if (!(-180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90)) return undefined;
  // `version` is the Protomaps build, named after the day of its OpenStreetMap data. (`mapDate`: as
  // the web app stores it)
  const day = String(mapDate ?? version).match(/^(\d{4})-?(\d\d)-?(\d\d)$/);
  const date = day?.slice(1).join("-");
  return {
    countries: countries as string[],
    bounds: [w, s, e, n],
    roadLimitM,
    ...(date && !Number.isNaN(Date.parse(date)) && { mapDate: date }),
  };
}

/** Whether they are the same area; the map's date may differ. */
export const sameRegion = (a: ServedRegion, b: ServedRegion) =>
  a.countries.join() === b.countries.join() &&
  a.bounds.join() === b.bounds.join() &&
  a.roadLimitM === b.roadLimitM;
