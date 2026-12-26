import { env, tell } from "../base/env.ts";
import { LatLng, LatLngBounds, type LatLngLike, toLatLng } from "../base/latlng.ts";
import { MVCObject, MVCObjectImpl } from "../base/mvc.ts";
import { publish } from "../base/publish.ts";
import { stateOf } from "../base/state.ts";
import { decodePolyline, encoding } from "../geometry/poly.ts";
import type { MapImpl } from "../map/map.ts";
import { Marker, type MarkerImpl } from "../overlays/marker.ts";
import { Polyline, type PolylineImpl } from "../overlays/shapes.ts";
import { answer, ask, HttpError, MapsRequestError, refuse, statusOf } from "./api.ts";
import { Geocoder } from "./geocoder.ts";
import { type GeocoderResult, harmless } from "./photon.ts";

type PlaceLike = string | LatLngLike | { location?: LatLngLike; query?: string; placeId?: string };

/** Our router's way of travelling for the API's. */
const COSTING: Record<string, string> = {
  DRIVING: "auto",
  TWO_WHEELER: "motor_scooter",
  WALKING: "pedestrian",
  BICYCLING: "bicycle",
};

const LANGUAGES: Record<string, string> = {
  de: "de-DE",
  en: "en-US",
  fr: "fr-FR",
  nl: "nl-NL",
  tr: "tr-TR",
  ar: "ar-SA",
  es: "es-ES",
  it: "it-IT",
  pl: "pl-PL",
  pt: "pt-PT",
  cs: "cs-CZ",
  da: "da-DK",
  sv: "sv-SE",
};

interface Stop {
  at: LatLng;
  /** `stopover: false` */
  passed?: boolean;
  found?: GeocoderResult;
  address?: string;
}

/** How to travel, in our router's words, with what the site wants to avoid. */
function travel(request: Record<string, unknown>) {
  const costing = COSTING[String(request.travelMode ?? "DRIVING").toUpperCase()];
  if (!costing)
    refuse(
      `there are no routes by ${String(request.travelMode)}: only DRIVING, TWO_WHEELER, BICYCLING, WALKING`,
    );
  if (request.drivingOptions)
    tell("drivingOptions: times are for usual traffic, whenever the trip starts");
  const options = {
    ...(request.avoidFerries ? { use_ferry: 0 } : {}),
    ...(costing === "auto" && request.avoidHighways ? { use_highways: 0 } : {}),
    ...(costing === "auto" && request.avoidTolls ? { use_tolls: 0 } : {}),
    // (scooters have no motorways and tolls to avoid, only main roads)
    ...(costing === "motor_scooter" && request.avoidHighways ? { use_primary: 0 } : {}),
  };
  return { costing, costing_options: { [costing]: options } };
}

async function locate(
  place: PlaceLike | null | undefined,
  region: unknown,
): Promise<Stop | undefined> {
  if (!place) return undefined;
  if (typeof place === "object") {
    const at = toLatLng(place) ?? toLatLng((place as { location?: LatLngLike }).location);
    if (at) return { at };
  }
  const { query, placeId } = (typeof place === "object" ? place : {}) as {
    query?: string;
    placeId?: string;
  };
  const text = typeof place === "string" ? place : query;
  if (!text && !placeId) return undefined;
  try {
    const { results } = await new Geocoder().geocode(
      text ? { address: text, region: region as string } : { placeId },
    );
    const found = results[0];
    return found && { at: found.geometry.location, found, address: found.formatted_address };
  } catch (error) {
    // no such place; anything else is no answer about the place
    if ((error as MapsRequestError).code === "ZERO_RESULTS") return undefined;
    throw error;
  }
}

/** Only when asked for: without `unitSystem` the origin's country decides, and we route in metric ones. */
const imperial = (system: unknown) => system === 1;

export function distanceText(metres: number, inMiles: boolean): string {
  const number = (v: number, digits: number) =>
    new Intl.NumberFormat(env.language, { maximumFractionDigits: digits }).format(v);
  if (inMiles) {
    const miles = metres / 1609.344;
    if (miles < 0.1) return `${number(Math.round(metres * 3.28084), 0)} ft`;
    return `${number(miles, miles < 100 ? 1 : 0)} mi`;
  }
  if (metres < 1000) return `${number(Math.max(1, Math.round(metres)), 0)} m`;
  return `${number(metres / 1000, metres < 100_000 ? 1 : 0)} km`;
}

export function durationText(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const unit = (n: number, name: "day" | "hour" | "minute") =>
    new Intl.NumberFormat(env.language, { style: "unit", unit: name, unitDisplay: "long" }).format(
      n,
    );
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return [unit(days, "day"), hours && unit(hours, "hour")].filter(Boolean).join(" ");
  if (hours)
    return [unit(hours, "hour"), minutes % 60 && unit(minutes % 60, "minute")]
      .filter(Boolean)
      .join(" ");
  return unit(minutes, "minute");
}

interface Trip {
  status?: number;
  legs: Array<{
    shape: string;
    summary: { length: number; time: number };
    maneuvers: Array<{
      type: number;
      instruction: string;
      length: number;
      time: number;
      begin_shape_index: number;
      end_shape_index: number;
      street_names?: string[];
    }>;
  }>;
  locations?: Array<{ original_index?: number }>;
}

/** Manoeuvre names of the API for the router's types. */
const MANEUVERS: Record<number, string> = {
  9: "turn-slight-right",
  10: "turn-right",
  11: "turn-sharp-right",
  12: "uturn-right",
  13: "uturn-left",
  14: "turn-sharp-left",
  15: "turn-left",
  16: "turn-slight-left",
  17: "straight",
  18: "ramp-right",
  19: "ramp-left",
  20: "ramp-right",
  21: "ramp-left",
  22: "straight",
  23: "keep-right",
  24: "keep-left",
  25: "merge",
  26: "roundabout-right",
  28: "ferry",
};

/** Text of the router as the HTML the API has there. */
const asHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const value = (n: number, text: string) => ({ value: Math.round(n), text });

export interface DirectionsLeg {
  distance: { value: number; text: string };
  duration: { value: number; text: string };
  start_location: LatLng;
  end_location: LatLng;
  start_address: string;
  end_address: string;
  steps: Array<Record<string, unknown> & { path: LatLng[] }>;
  [key: string]: unknown;
}
export interface DirectionsRoute {
  legs: DirectionsLeg[];
  bounds: LatLngBounds;
  overview_path: LatLng[];
  overview_polyline: string;
  waypoint_order: number[];
  warnings: string[];
  copyrights: string;
  summary: string;
}
export interface DirectionsResult {
  routes: DirectionsRoute[];
  request: Record<string, unknown>;
  geocoded_waypoints: object[];
}

function routeOf(
  trip: Trip,
  stops: Stop[],
  order: number[],
  mode: string,
  miles: boolean,
): DirectionsRoute {
  const bounds = new LatLngBounds();
  const overview: LatLng[] = [];
  const longest = new Map<string, number>();
  // (a point that is only passed starts no leg)
  const inOrder = [stops[0], ...order.map((i) => stops[i + 1]), stops.at(-1)].filter(
    (s) => !s?.passed,
  );
  const legs = trip.legs.map((leg, l): DirectionsLeg => {
    const path = decodePolyline(leg.shape, 6).map(([lat, lng]) => new LatLng(lat, lng));
    for (const p of path) bounds.extend(p);
    overview.push(...path);
    const steps = leg.maneuvers
      // arriving is no step of its own
      .filter((m) => m.end_shape_index > m.begin_shape_index)
      .map((m) => {
        const part = path.slice(m.begin_shape_index, m.end_shape_index + 1);
        for (const name of m.street_names ?? [])
          longest.set(name, (longest.get(name) ?? 0) + m.length);
        const encoded = encoding.encodePath(part);
        return {
          distance: value(m.length * 1000, distanceText(m.length * 1000, miles)),
          duration: value(m.time, durationText(m.time)),
          instructions: asHtml(m.instruction),
          html_instructions: asHtml(m.instruction),
          maneuver: MANEUVERS[m.type] ?? "",
          path: part,
          lat_lngs: part,
          start_location: part[0] as LatLng,
          end_location: part.at(-1) as LatLng,
          start_point: part[0] as LatLng,
          end_point: part.at(-1) as LatLng,
          encoded_lat_lngs: encoded,
          polyline: { points: encoded },
          travel_mode: mode,
        };
      });
    const address = (s: Stop | undefined) => s?.address ?? s?.at.toUrlValue() ?? "";
    return {
      distance: value(leg.summary.length * 1000, distanceText(leg.summary.length * 1000, miles)),
      duration: value(leg.summary.time, durationText(leg.summary.time)),
      start_location: path[0] as LatLng,
      end_location: path.at(-1) as LatLng,
      start_address: address(inOrder[l]),
      end_address: address(inOrder[l + 1]),
      steps,
      via_waypoints: [],
      via_waypoint: [],
      traffic_speed_entry: [],
    };
  });
  // the picture of the whole way: no more points than it takes
  const every = Math.max(1, Math.ceil(overview.length / 1500));
  const overview_path = overview.filter((_, i) => i % every === 0 || i === overview.length - 1);
  return {
    legs,
    bounds,
    overview_path,
    overview_polyline: encoding.encodePath(overview_path),
    waypoint_order: order,
    warnings: [],
    copyrights: "© OpenStreetMap contributors",
    summary: harmless([...longest].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ""),
  };
}

async function route(
  request: Record<string, unknown>,
): Promise<{ status: string; result: DirectionsResult }> {
  const result: DirectionsResult = { routes: [], request, geocoded_waypoints: [] };
  const mode = String(request.travelMode ?? "DRIVING").toUpperCase();
  const way = travel(request);
  const waypoints = (request.waypoints as Array<{ location: PlaceLike; stopover?: boolean }>) ?? [];
  // our router's limit: start, end and eight between
  if (waypoints.length > 8) return { status: "MAX_WAYPOINTS_EXCEEDED", result };
  const stops = await Promise.all(
    [
      request.origin as PlaceLike,
      ...waypoints.map((w) => w.location ?? w),
      request.destination as PlaceLike,
    ].map((p) => locate(p as PlaceLike, request.region)),
  );
  if (stops.some((s) => !s)) return { status: "NOT_FOUND", result };
  const known = (stops as Stop[]).map((s, i) =>
    i > 0 && i < stops.length - 1 && waypoints[i - 1]?.stopover === false
      ? { ...s, passed: true }
      : s,
  );
  const optimize = !!request.optimizeWaypoints && waypoints.length > 1;
  const json = {
    locations: known.map((s) => ({
      lat: s.at.lat(),
      lon: s.at.lng(),
      type: s.passed ? "through" : "break",
    })),
    ...way,
    ...(request.provideRouteAlternatives && known.length === 2 ? { alternates: 2 } : {}),
    directions_options: {
      units: "kilometers",
      language: LANGUAGES[String(request.language ?? env.language).slice(0, 2)] ?? "en-US",
    },
  };
  const { trip, alternates } = await ask<{ trip: Trip; alternates?: Array<{ trip: Trip }> }>(
    optimize ? "/v0/route/optimized" : "/v0/route",
    { json: JSON.stringify(json) },
  );
  const order = optimize
    ? (trip.locations ?? []).slice(1, -1).map((l) => (l.original_index ?? 1) - 1)
    : waypoints.map((_, i) => i);
  const miles = imperial(request.unitSystem);
  result.routes = [trip, ...(alternates ?? []).map((a) => a.trip)].map((t) =>
    routeOf(t, known, order, mode, miles),
  );
  result.geocoded_waypoints = known.map((s) => ({
    geocoder_status: "OK",
    place_id: s.found?.place_id ?? `at:${s.at.toUrlValue(5)}`,
    types: s.found?.types ?? ["street_address"],
  }));
  return { status: result.routes.length ? "OK" : "ZERO_RESULTS", result };
}

/** What the router says when there is no way, in the API's words. */
function routingStatus(error: unknown): string {
  // (a place to look up first: the geocoder has said why not)
  if (error instanceof MapsRequestError) return error.code;
  if (error instanceof HttpError) {
    const code = (error.body as { error?: { code?: string } } | undefined)?.error?.code;
    if (code === "no_route") return "ZERO_RESULTS";
    if (code === "too_far") return "MAX_ROUTE_LENGTH_EXCEEDED";
  }
  return statusOf(error);
}

/** `google.maps.DirectionsService` */
export class DirectionsServiceImpl {
  _init() {}
  route(
    request: Record<string, unknown>,
    callback?: ((result: DirectionsResult | null, status: string) => void) | null,
  ): Promise<DirectionsResult> {
    const empty = { routes: [], request, geocoded_waypoints: [] } as DirectionsResult;
    const work =
      request?.origin && request.destination
        ? route(request).catch((error: unknown) => ({
            status: routingStatus(error),
            result: empty,
          }))
        : Promise.resolve({ status: "INVALID_REQUEST", result: empty });
    return answer("Directions Service", work, callback);
  }
}
export const DirectionsService = publish(DirectionsServiceImpl, "DirectionsService");

/** `google.maps.DirectionsRenderer` */
export class DirectionsRendererImpl extends MVCObjectImpl {
  override _init(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  setMap(map: MapImpl | null) {
    this.set("map", map ?? null);
  }
  getMap(): MapImpl | null | undefined {
    return this.get("map") as MapImpl | undefined;
  }
  setDirections(directions: DirectionsResult | null) {
    this.set("directions", directions);
  }
  getDirections(): DirectionsResult | null | undefined {
    return this.get("directions") as DirectionsResult | undefined;
  }
  setRouteIndex(index: number) {
    this.set("routeIndex", index);
  }
  getRouteIndex(): number {
    return Number(this.get("routeIndex") ?? 0);
  }
  setPanel(panel: HTMLElement | null) {
    this.set("panel", panel);
  }
  getPanel(): HTMLElement | null | undefined {
    return this.get("panel") as HTMLElement | undefined;
  }
  setOptions(options?: Record<string, unknown> | null) {
    this.setValues(options);
  }
  override _changed(key: string) {
    const state = stateOf(this);
    if (key === "directions") state.fit = true;
    if (state.waiting) return;
    state.waiting = true;
    // several options in a row are one drawing
    queueMicrotask(() => {
      state.waiting = false;
      render(this);
    });
  }
}
export const DirectionsRenderer = publish(DirectionsRendererImpl, "DirectionsRenderer", MVCObject);

function render(self: DirectionsRendererImpl) {
  const state = stateOf(self);
  for (const o of (state.drawn as Array<PolylineImpl | MarkerImpl> | undefined) ?? [])
    o.setMap(null);
  state.drawn = [];
  const map = self.getMap();
  const route = self.getDirections()?.routes?.[self.getRouteIndex()];
  drawPanel(self, route);
  if (!map || !route) return;
  const drawn: Array<PolylineImpl | MarkerImpl> = [];
  if (!self.get("suppressPolylines")) {
    const path = route.legs?.flatMap((l) => l.steps?.flatMap((s) => s.path) ?? []);
    drawn.push(
      new Polyline({
        strokeColor: "#3b78e7",
        strokeOpacity: 0.75,
        strokeWeight: 5,
        clickable: false,
        ...((self.get("polylineOptions") as object) ?? {}),
        path: path?.length ? path : (route.overview_path ?? []),
        map,
      }),
    );
  }
  if (!self.get("suppressMarkers")) {
    const legs = route.legs ?? [];
    const points = [legs[0]?.start_location, ...legs.map((l) => l.end_location)];
    points.forEach((position, i) => {
      if (position)
        drawn.push(
          new Marker({
            label: String.fromCharCode(65 + (i % 26)),
            ...((self.get("markerOptions") as object) ?? {}),
            position,
            map,
          }),
        );
    });
  }
  state.drawn = drawn;
  if (state.fit && !self.get("preserveViewport") && route.bounds) map.fitBounds(route.bounds);
  state.fit = false;
}

function drawPanel(self: DirectionsRendererImpl, route: DirectionsRoute | undefined) {
  const state = stateOf(self);
  (state.panel as HTMLElement | undefined)?.remove();
  state.panel = undefined;
  const parent = self.getPanel();
  if (!parent || !route) return;
  const doc = parent.ownerDocument;
  const root = doc.createElement("div");
  root.className = "adp";
  root.dir = "auto";
  const add = (to: HTMLElement, tag: string, className: string, text = "") => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = text;
    to.append(el);
    return el;
  };
  for (const leg of route.legs) {
    add(root, "div", "adp-placemark adp-text", leg.start_address);
    add(root, "div", "adp-summary", `${leg.distance.text} · ${leg.duration.text}`);
    const list = add(root, "ol", "adp-directions");
    for (const step of leg.steps) {
      const item = add(list, "li", "adp-substep");
      // our router's text, escaped above: shown as text, never as HTML
      const plain = doc.createElement("textarea");
      plain.innerHTML = String(step.instructions);
      add(item, "span", "adp-step", plain.value);
      add(item, "span", "adp-distance", ` ${(step.distance as { text: string }).text}`);
    }
  }
  add(root, "div", "adp-placemark adp-text", route.legs.at(-1)?.end_address);
  add(root, "div", "adp-legal", route.copyrights);
  parent.append(root);
  state.panel = root;
}

/** `google.maps.DistanceMatrixService` */
export class DistanceMatrixServiceImpl {
  _init() {}
  getDistanceMatrix(
    request: Record<string, unknown>,
    callback?: ((result: unknown, status: string) => void) | null,
  ): Promise<unknown> {
    const work = matrix(request ?? {}).catch((error: unknown) => ({
      status: routingStatus(error) === "ZERO_RESULTS" ? "UNKNOWN_ERROR" : routingStatus(error),
      result: null,
    }));
    return answer("Distance Matrix Service", work, callback);
  }
}
export const DistanceMatrixService = publish(DistanceMatrixServiceImpl, "DistanceMatrixService");

async function matrix(request: Record<string, unknown>) {
  const origins = (request.origins as PlaceLike[] | undefined) ?? [];
  const destinations = (request.destinations as PlaceLike[] | undefined) ?? [];
  if (!origins.length || !destinations.length) return { status: "INVALID_REQUEST", result: null };
  if (origins.length > 25 || destinations.length > 25)
    return { status: "MAX_DIMENSIONS_EXCEEDED", result: null };
  if (origins.length * destinations.length > 100)
    return { status: "MAX_ELEMENTS_EXCEEDED", result: null };
  const way = travel(request);
  const all = (places: PlaceLike[]) => Promise.all(places.map((p) => locate(p, request.region)));
  const [from, to] = await Promise.all([all(origins), all(destinations)]);
  const known = (list: Array<Stop | undefined>) => list.filter((s): s is Stop => !!s);
  const place = (s: Stop) => ({ lat: s.at.lat(), lon: s.at.lng() });
  const [a, b] = [known(from), known(to)];
  const cells =
    a.length && b.length
      ? (
          await ask<{
            sources_to_targets: Array<Array<{ distance: number | null; time: number | null }>>;
          }>("/v0/matrix", {
            json: JSON.stringify({ sources: a.map(place), targets: b.map(place), ...way }),
          })
        ).sources_to_targets
      : [];
  const miles = imperial(request.unitSystem);
  const address = (s: Stop | undefined) => s?.address ?? s?.at.toUrlValue() ?? "";
  return {
    status: "OK",
    result: {
      originAddresses: from.map(address),
      destinationAddresses: to.map(address),
      rows: from.map((s) => ({
        elements: to.map((t) => {
          if (!s || !t) return { status: "NOT_FOUND" };
          const cell = cells[a.indexOf(s)]?.[b.indexOf(t)];
          if (!cell || cell.time === null || cell.distance === null)
            return { status: "ZERO_RESULTS" };
          return {
            status: "OK",
            distance: value(cell.distance * 1000, distanceText(cell.distance * 1000, miles)),
            duration: value(cell.time, durationText(cell.time)),
          };
        }),
      })),
    },
  };
}
