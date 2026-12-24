import type { Offer } from "./offers.ts";

/** A question as a site asked it, turned into the one our own service gets. */
export interface Question {
  offer: Offer;
  url: string;
  /** More work than usual (a long route, a big matrix): costs this many times the points. */
  weight: number;
}

export class BadRequest extends Error {
  readonly code: "bad_request" | "too_far";
  constructor(message: string, code: BadRequest["code"] = "bad_request") {
    super(message);
    this.code = code;
  }
}

export interface Upstreams {
  geocoder: string;
  valhalla: string;
  transit: string;
}

function number(params: URLSearchParams, key: string, min: number, max: number) {
  const text = params.get(key);
  if (text === null || text === "") return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max)
    throw new BadRequest(`${key} must be a number from ${min} to ${max}`);
  return value;
}

/** Filters of the search, which may be given more than once. */
const REPEATED = new Set(["osm_tag", "layer"]);

/** Only these parameters go on: what isn't documented isn't promised, and can't be used up. */
function only(params: URLSearchParams, keys: string[]) {
  const kept = new URLSearchParams();
  for (const key of keys)
    for (const value of params.getAll(key).slice(0, REPEATED.has(key) ? 10 : 1))
      kept.append(key, value);
  return kept;
}

const MAX_QUERY = 200;

export function search(params: URLSearchParams, upstream: Upstreams): Question {
  const q = params.get("q")?.trim();
  if (!q) throw new BadRequest("q is missing");
  if (q.length > MAX_QUERY) throw new BadRequest(`q is longer than ${MAX_QUERY} characters`);
  number(params, "lat", -90, 90);
  number(params, "lon", -180, 180);
  number(params, "limit", 1, 50);
  const kept = only(params, [
    "q",
    "lat",
    "lon",
    "limit",
    "lang",
    "bbox",
    "osm_tag",
    "layer",
    "zoom",
  ]);
  return { offer: "search", url: `${upstream.geocoder}/api?${kept}`, weight: 1 };
}

export function reverse(params: URLSearchParams, upstream: Upstreams): Question {
  if (
    number(params, "lat", -90, 90) === undefined ||
    number(params, "lon", -180, 180) === undefined
  )
    throw new BadRequest("lat and lon are missing");
  number(params, "limit", 1, 50);
  number(params, "radius", 0, 50);
  const kept = only(params, ["lat", "lon", "limit", "lang", "radius", "osm_tag", "layer"]);
  return { offer: "search", url: `${upstream.geocoder}/reverse?${kept}`, weight: 1 };
}

const COSTINGS = new Set([
  "auto",
  "bicycle",
  "pedestrian",
  "motor_scooter",
  "motorcycle",
  "truck",
  "bus",
  "taxi",
]);
export const MAX_STOPS = 10;
export const MAX_MATRIX = 100;
interface Reach {
  /** Straight line over all stops, in km: beyond it one route holds a worker for seconds. */
  max: number;
  /**
   * And between any two stops where the router fills a matrix (its own limits,
   * scripts/data/valhalla-limits.sh and Valhalla's defaults).
   */
  matrix: number;
  /** Each so many km cost as much again: a long walk is far more work than a drive as long. */
  step: number;
}
export const REACH: Record<string, Reach> = {
  pedestrian: { max: 50, matrix: 50, step: 10 },
  bicycle: { max: 150, matrix: 150, step: 30 },
  motor_scooter: { max: 300, matrix: 200, step: 60 },
};
export const REACH_ROAD: Reach = { max: 1500, matrix: 400, step: 300 };
/** Isochrones, as in scripts/data/valhalla-limits.sh. */
const CONTOURS = { count: 2, time: 60, distance: 25 };

interface Location {
  lat: number;
  lon: number;
}
/** What of a stop and of a question goes on; the rest of Valhalla's fields can make it very dear. */
const STOP_KEYS = ["lat", "lon", "type", "heading", "heading_tolerance"];
const ROUTE_KEYS = [
  "locations",
  "sources",
  "targets",
  "costing",
  "costing_options",
  "alternates",
  "units",
  "language",
  "directions_type",
  "directions_options",
  "date_time",
  "contours",
  "polygons",
];
const pick = (from: object, keys: string[]) =>
  Object.fromEntries(Object.entries(from).filter(([key]) => keys.includes(key)));

function locations(value: unknown, name: string): Location[] {
  if (!Array.isArray(value)) throw new BadRequest(`${name} is missing`);
  for (const l of value as Array<Partial<Location> | null>)
    if (
      !l ||
      !(typeof l.lat === "number" && Math.abs(l.lat) <= 90) ||
      !(typeof l.lon === "number" && Math.abs(l.lon) <= 180)
    )
      throw new BadRequest(`${name}: each needs lat and lon as numbers`);
  return value.map((l) => pick(l, STOP_KEYS) as unknown as Location);
}

export function km(a: Location, b: Location): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function contours(value: unknown) {
  const { count, ...most } = CONTOURS;
  if (!Array.isArray(value) || value.length < 1 || value.length > count)
    throw new BadRequest(`contours must be 1 to ${count}`);
  return value.map((c: Partial<Record<string, unknown>> | null) => {
    const kind = c?.time === undefined ? "distance" : "time";
    const size = c?.[kind];
    if (typeof size !== "number" || !(size > 0 && size <= most[kind]))
      throw new BadRequest(
        `a contour needs a time up to ${most.time} (minutes) or a distance up to ${most.distance} (km)`,
      );
    return { [kind]: size };
  });
}

export type RouteAction = "route" | "optimized_route" | "sources_to_targets" | "isochrone";

/**
 * Routing in Valhalla's own JSON (`?json=`), an open format with clients of its own.
 * `live`: whether other sites' routes use the live traffic (config.ts).
 */
export function route(
  action: RouteAction,
  params: URLSearchParams,
  upstream: Upstreams,
  live: boolean,
): Question {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(params.get("json") ?? "");
  } catch {
    throw new BadRequest("json is missing or isn't JSON");
  }
  if (!json || typeof json !== "object" || Array.isArray(json))
    throw new BadRequest("json must be an object");
  json = pick(json, ROUTE_KEYS);
  const costing = String(json.costing ?? "");
  if (!COSTINGS.has(costing))
    throw new BadRequest(`costing must be one of ${[...COSTINGS].join(", ")}`);
  const reach = REACH[costing] ?? REACH_ROAD;
  const far = (length: number) => 1 + Math.floor(length / reach.step);
  const matrixKm = (from: Location[], to: Location[]) => {
    const longest = Math.max(...from.flatMap((a) => to.map((b) => km(a, b))));
    if (longest > reach.matrix)
      throw new BadRequest(`two places are farther apart than ${reach.matrix} km`, "too_far");
    return longest;
  };
  let weight: number;
  if (action === "sources_to_targets") {
    const [from, to] = [locations(json.sources, "sources"), locations(json.targets, "targets")];
    json = { ...json, sources: from, targets: to };
    const cells = from.length * to.length;
    if (cells < 1 || cells > MAX_MATRIX)
      throw new BadRequest(`sources × targets must be 1 to ${MAX_MATRIX}`);
    weight = Math.ceil(cells / 10) * far(matrixKm(from, to));
  } else if (action === "isochrone") {
    const places = locations(json.locations, "locations");
    if (places.length !== 1) throw new BadRequest("locations must be one place");
    json = { ...json, locations: places, contours: contours(json.contours) };
    weight = 2;
  } else {
    const stops = locations(json.locations, "locations");
    json = { ...json, locations: stops };
    if (stops.length < 2 || stops.length > MAX_STOPS)
      throw new BadRequest(`locations must be 2 to ${MAX_STOPS}`);
    const length = stops.reduce((sum, s, i) => sum + (i ? km(stops[i - 1] as Location, s) : 0), 0);
    if (length > reach.max) throw new BadRequest(`longer than ${reach.max} km`, "too_far");
    if (![undefined, 0, 1, 2].includes(json.alternates as number | undefined))
      throw new BadRequest("alternates must be 0 to 2");
    weight = far(length);
    if (action === "optimized_route") {
      // first a matrix of all stops, to find their order
      matrixKm(stops, stops);
      weight += Math.ceil(stops.length ** 2 / 10);
    }
  }
  const options = (json.costing_options ?? {}) as Record<string, Record<string, unknown>>;
  if (!live)
    json = {
      ...json,
      costing_options: {
        ...options,
        [costing]: {
          ...options[costing],
          speed_types: ["freeflow", "constrained", "predicted"],
        },
      },
    };
  return {
    offer: "route",
    url: `${upstream.valhalla}/${action}?${new URLSearchParams({ json: JSON.stringify(json) })}`,
    weight,
  };
}

const PLACE = /^-?\d{1,2}(\.\d+)?,-?\d{1,3}(\.\d+)?(,-?\d+(\.\d+)?)?$/;

export function transit(params: URLSearchParams, upstream: Upstreams): Question {
  for (const key of ["fromPlace", "toPlace"])
    if (!PLACE.test(params.get(key) ?? "")) throw new BadRequest(`${key} must be "lat,lon"`);
  number(params, "numItineraries", 1, 6);
  number(params, "maxTransfers", 0, 20);
  // walks only to and from the stops: shared vehicles cost the router ten times as much
  const kept = only(params, [
    "fromPlace",
    "toPlace",
    "time",
    "arriveBy",
    "numItineraries",
    "pageCursor",
    "transitModes",
    "maxTransfers",
    "language",
  ]);
  return { offer: "transit", url: `${upstream.transit}/api/v6/plan?${kept}`, weight: 1 };
}
