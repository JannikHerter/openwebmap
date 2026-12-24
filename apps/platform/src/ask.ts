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

/** Only these parameters go on: what isn't documented isn't promised, and can't be used up. */
function only(params: URLSearchParams, keys: string[]) {
  const kept = new URLSearchParams();
  for (const key of keys) for (const value of params.getAll(key)) kept.append(key, value);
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
/** Straight line over all stops, in km: beyond it one route holds a worker for seconds. */
export const MAX_KM: Record<string, number> = { bicycle: 150, pedestrian: 50 };
const MAX_KM_ROAD = 1500;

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
  const farthest = MAX_KM[costing] ?? MAX_KM_ROAD;
  let weight = 1;
  if (action === "sources_to_targets") {
    const [from, to] = [locations(json.sources, "sources"), locations(json.targets, "targets")];
    json = { ...json, sources: from, targets: to };
    const cells = from.length * to.length;
    if (cells < 1 || cells > MAX_MATRIX)
      throw new BadRequest(`sources × targets must be 1 to ${MAX_MATRIX}`);
    if (from.some((a) => to.some((b) => km(a, b) > farthest)))
      throw new BadRequest(`farther than ${farthest} km`, "too_far");
    weight = Math.ceil(cells / 10);
  } else {
    const stops = locations(json.locations, "locations");
    json = { ...json, locations: stops };
    const least = action === "isochrone" ? 1 : 2;
    if (stops.length < least || stops.length > MAX_STOPS)
      throw new BadRequest(`locations must be ${least} to ${MAX_STOPS}`);
    const length = stops.reduce((sum, s, i) => sum + (i ? km(stops[i - 1] as Location, s) : 0), 0);
    if (length > farthest) throw new BadRequest(`longer than ${farthest} km`, "too_far");
    weight = 1 + Math.floor(length / 300);
    if (Number(json.alternates ?? 0) > 2) throw new BadRequest("alternates must be 0 to 2");
    if (action === "isochrone") {
      const contours = (json.contours ?? []) as Array<{ time?: number; distance?: number }>;
      if (!Array.isArray(contours) || contours.length > 4)
        throw new BadRequest("contours must be 1 to 4");
      if (contours.some((c) => Number(c?.time ?? 0) > 60 || Number(c?.distance ?? 0) > 60))
        throw new BadRequest("a contour is at most 60 minutes or 60 km");
      weight = 2;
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
