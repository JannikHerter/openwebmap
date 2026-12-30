import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import {
  DEFAULT_ROUTE_OPTIONS,
  type Route,
  type RouteOptions,
  type StreetMode,
} from "../directions/valhalla.ts";
import type { Visit } from "../directions/visits.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";

/*
 * The trip under way as it is stored on this device (localStorage), so that navigation can go on
 * after the browser dropped the tab or the phone restarted: KeptNavigation.tsx writes and offers it.
 * In two parts, since the route can be some 100 kB and the rest is written every minute. The Android
 * app's core/nav/KeptTrip.kt is the same.
 */
export const TRIP_KEY = "trip";
const TRIP_ROUTE_KEY = "trip-route";

/** So long after its last sign of life a trip is still offered: a long break, not yesterday's trip. */
const TRIP_LASTS_MS = 4 * 3_600_000;

/** Another format: another version, and a trip of the old one is forgotten. */
const VERSION = 1;

export function forgetTrip(): void {
  try {
    // (the route first: it never stays without its trip, which is what a start looks for)
    for (const key of [TRIP_ROUTE_KEY, TRIP_KEY]) localStorage.removeItem(`owm:${key}`);
  } catch {
    // storage blocked: nothing was kept
  }
}

export interface KeptTrip {
  mode: StreetMode;
  options: RouteOptions;
  /** Of the route: where it starts, the stops, the destination. */
  waypoints: Place[];
  /** How many of the stops are behind, as navigation counted them. */
  reached: number;
  /** Automatic stays at the waypoints (`AppState.charging`). */
  charging?: Array<Visit | null>;
  /** The options are this trip's (a shared link's), not the device's own. */
  tripOnly?: boolean;
  /** The route is a track to follow: another way to its end is not the same trip. */
  track?: boolean;
  /** For when there is no connection to ask for a new one. */
  route?: Route;
}

interface Stored extends Omit<KeptTrip, "route"> {
  v: number;
  /** When the trip was last alive (epoch ms). */
  at: number;
  /** Which stored route belongs to it: the two are written one after the other. */
  routeOf: number;
}

/** What the question and the way there need of a place, not its address or its other tags. */
function slim(place: Place): Place {
  const { id, name, lngLat, category, osm, charger, visit, isPin, isMyLocation } = place;
  return { id, name, lngLat, category, osm, charger, visit, isPin, isMyLocation };
}

/** Writes the trip, at its start and whenever it changes. The route only when it is another one. */
export function tripStore() {
  let last: Stored | undefined;
  let shape: Route["shape"] | undefined;
  const write = () => !!last && writeStored(TRIP_KEY, { ...last, at: Date.now() });
  return {
    keep({ route, ...trip }: KeptTrip) {
      const now = Date.now();
      const other = route && route.shape !== shape ? route : undefined;
      // (one more than the last: two routes within a millisecond)
      const routeOf = other ? Math.max(now, (last?.routeOf ?? 0) + 1) : (last?.routeOf ?? now);
      last = { ...trip, waypoints: trip.waypoints.map(slim), v: VERSION, at: now, routeOf };
      // the trip before its route (`forgetTrip`)
      if (write() && other) {
        shape = other.shape;
        // without what only planning shows
        const {
          baselineShape: _baseline,
          closureComparison: _comparison,
          elevation: _elevation,
          ...rest
        } = other;
        const line = encodePolyline(shape, 6);
        // (a full storage: the trip can still go on with a connection)
        writeStored(TRIP_ROUTE_KEY, { ...rest, shape: line, routeOf });
      }
    },
    /** The trip is still under way. */
    stillGoing: write,
  };
}

const isPoint = (p: unknown) =>
  Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n));

const isPlace = (p: Partial<Place> | null): p is Place =>
  typeof p?.id === "string" && typeof p.name === "string" && isPoint(p.lngLat);

function readRoute(routeOf: number): Route | undefined {
  const stored = readStored<(Omit<Route, "shape"> & { shape: string; routeOf: number }) | null>(
    TRIP_ROUTE_KEY,
    null,
  );
  if (stored?.routeOf !== routeOf) return undefined;
  const { routeOf: _of, ...route } = stored;
  const shape = decodePolyline(stored.shape, 6) as Route["shape"];
  const inside = (i: unknown) => Number.isInteger(i) && (i as number) >= 0 && !!shape[i as number];
  const good =
    shape.length >= 2 &&
    shape.every(isPoint) &&
    Number.isFinite(route.timeS) &&
    Number.isFinite(route.lengthM) &&
    typeof route.costing === "string" &&
    route.maneuvers.length > 0 &&
    route.maneuvers.every(
      (m) =>
        inside(m.beginShapeIndex) &&
        typeof m.instruction === "string" &&
        Array.isArray(m.streetNames),
    );
  if (!good) return undefined;
  // (JSON has no `undefined`: a leg without a time is null there)
  const legTimesS = route.legTimesS?.map((s) => s ?? undefined);
  return { ...route, shape, ...(legTimesS && { legTimesS }) };
}

/** The stored trip, if there is one that can still be used. A broken or old one is forgotten. */
export function readTrip(now = Date.now()): KeptTrip | undefined {
  try {
    // (null, or no JSON: not one of ours either)
    const { v, at, routeOf, ...trip } = readStored<Stored | null>(TRIP_KEY, null) as Stored;
    const good =
      v === VERSION &&
      // (a little into the future: the clock was corrected meanwhile)
      Math.abs(now - at) <= TRIP_LASTS_MS &&
      ["auto", "bicycle", "pedestrian"].includes(trip.mode) &&
      typeof trip.options === "object" &&
      trip.waypoints.length >= 2 &&
      trip.waypoints.every(isPlace) &&
      Number.isInteger(trip.reached) &&
      trip.reached >= 0 &&
      trip.reached <= trip.waypoints.length - 2;
    if (good) {
      let route: Route | undefined;
      try {
        route = readRoute(routeOf);
      } catch {
        // the trip can go on with a new one
      }
      const options = { ...DEFAULT_ROUTE_OPTIONS, ...trip.options };
      return { ...trip, options, ...(route && { route }) };
    }
  } catch {
    // not one of ours
  }
  forgetTrip();
  return undefined;
}
