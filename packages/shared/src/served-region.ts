import { REGION_BOX, REGION_CODES, REGION_ISLANDS, ROAD_ROUTE_LIMIT_M } from "./region.ts";

/**
 * What the server has data for: `/tiles/region.json`, written with the tiles (`region_json` in
 * scripts/data/regions.sh), so a server can add countries without an update of the apps. Until
 * it is there (the first start, an older server), the values the app was built with count.
 */
export type RegionBox = readonly [west: number, south: number, east: number, north: number];

export interface ServedRegion {
  /** ISO codes in lower case: the countries with roads, places and addresses. */
  countries: readonly string[];
  /** Where the detailed map is, without the islands. It has more than the countries. */
  bounds: RegionBox;
  /**
   * The same for islands far from the rest (the Canaries, the Azores …): a box each, not one around
   * everything, which would be half ocean. Apps from before 2027 only know `bounds`.
   */
  islands: readonly RegionBox[];
  /** The longest car trip the router accepts: the sum of the straight lines between the stops. */
  roadLimitM: number;
  /** Layers whose tiles the server hands out one by one ("basemap"). The others are read out of their archives. */
  tiles: Readonly<Record<string, NamedTiles>>;
}

/**
 * Tiles with an address each, `<path>/<z>/<x>/<y>`. The path names the build, so a tile never
 * changes and may be kept for good. It is how an app gets tiles that the server stores packed
 * (engine/tools/tile-serve). The server needs the archive as well: the first visit, offline areas and
 * older apps read it.
 */
export interface NamedTiles {
  path: string;
  minzoom: number;
  maxzoom: number;
  /** Nothing is asked for beyond it. An archive says so in its header. */
  bounds?: RegionBox;
}

export const REGION_PATH = "/tiles/region.json";

export const BUILT_IN_REGION: ServedRegion = {
  countries: REGION_CODES,
  bounds: REGION_BOX,
  islands: REGION_ISLANDS,
  roadLimitM: ROAD_ROUTE_LIMIT_M,
  tiles: {},
};

/** Every box with the detailed map, the large one first. */
export const regionBoxes = ({ bounds, islands }: ServedRegion): readonly RegionBox[] => [
  bounds,
  ...islands,
];

/** The box around all of them: mostly sea between the islands. */
export function aroundRegion(region: ServedRegion): RegionBox {
  const side = (i: 0 | 1 | 2 | 3) => regionBoxes(region).map((box) => box[i]);
  return [Math.min(...side(0)), Math.min(...side(1)), Math.max(...side(2)), Math.max(...side(3))];
}

/** Whether a point has the detailed map around it, or is at most `margin` degrees beyond a box. */
export const inRegion = (region: ServedRegion, lon: number, lat: number, margin = 0): boolean =>
  regionBoxes(region).some(
    ([w, s, e, n]) =>
      lon >= w - margin && lon <= e + margin && lat >= s - margin && lat <= n + margin,
  );

function isBox(box: unknown): box is RegionBox {
  if (!Array.isArray(box) || box.length !== 4) return false;
  if (!box.every((x) => typeof x === "number" && Number.isFinite(x))) return false;
  const [w, s, e, n] = box as [number, number, number, number];
  return -180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90;
}

const isZoom = (zoom: unknown): zoom is number =>
  Number.isInteger(zoom) && 0 <= (zoom as number) && (zoom as number) <= 24;

/** One layer's offer, if it makes sense. Only a path of the tiles' own: requests to the server follow from it. */
function parseTiles(tiles: unknown): NamedTiles | undefined {
  if (typeof tiles !== "object" || tiles === null) return undefined;
  const { path, minzoom, maxzoom, bounds } = tiles as Record<string, unknown>;
  if (typeof path !== "string" || !/^\/tiles\/[a-z0-9-]+\/[0-9a-z]+$/.test(path)) return undefined;
  if (!isZoom(minzoom) || !isZoom(maxzoom) || minzoom > maxzoom) return undefined;
  if (bounds === undefined) return { path, minzoom, maxzoom };
  return isBox(bounds) ? { path, minzoom, maxzoom, bounds } : undefined;
}

/** The file's content, if it makes sense. Fields it has beyond these are for later versions. */
export function parseRegion(json: unknown): ServedRegion | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  // (a server's data from before the islands has no such field)
  const { countries, bounds, islands = [], roadLimitM, tiles } = json as Record<string, unknown>;
  if (
    !Array.isArray(countries) ||
    !countries.length ||
    !countries.every((c) => typeof c === "string" && /^[a-z]{2}$/.test(c)) ||
    !isBox(bounds) ||
    !Array.isArray(islands) ||
    !islands.every(isBox) ||
    typeof roadLimitM !== "number" ||
    !(roadLimitM > 0 && Number.isFinite(roadLimitM))
  )
    return undefined;
  // one that makes no sense leaves that layer to its archive
  const named: Record<string, NamedTiles> = {};
  for (const [layer, offer] of Object.entries(typeof tiles === "object" && tiles ? tiles : {})) {
    const parsed = /^[a-z-]+$/.test(layer) ? parseTiles(offer) : undefined;
    if (parsed) named[layer] = parsed;
  }
  return {
    countries: countries as string[],
    bounds,
    islands,
    roadLimitM,
    tiles: named,
  };
}

/** Whether the map looks the same for both. How its tiles get here makes no difference to it. */
export const sameRegion = (a: ServedRegion, b: ServedRegion) =>
  a.countries.join() === b.countries.join() &&
  JSON.stringify(regionBoxes(a)) === JSON.stringify(regionBoxes(b)) &&
  a.roadLimitM === b.roadLimitM;
