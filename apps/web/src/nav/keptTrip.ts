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
import { forgetTrip, TRIP_KEY, TRIP_LASTS_MS, TRIP_ROUTE_KEY } from "./tripWaits.ts";

/**
 * The trip under way as it is stored (tripWaits.ts says why). Another format: another `VERSION`,
 * and a trip of the old one is forgotten. The Android app's core/nav/KeptTrip.kt is the same.
 */
const VERSION = 1;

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
  const write = () => {
    if (last) writeStored(TRIP_KEY, { ...last, at: Date.now() });
  };
  return {
    keep({ route, ...trip }: KeptTrip) {
      const now = Date.now();
      let routeOf = last?.routeOf ?? now;
      if (route && route.shape !== shape) {
        shape = route.shape;
        // (one more than the last: two routes within a millisecond)
        routeOf = Math.max(now, routeOf + 1);
        // without what only planning shows
        const {
          baselineShape: _baseline,
          closureComparison: _comparison,
          elevation: _elevation,
          ...rest
        } = route;
        const line = encodePolyline(shape, 6);
        // (a full storage: the trip can still go on with a connection)
        writeStored(TRIP_ROUTE_KEY, { ...rest, shape: line, routeOf });
      }
      last = { ...trip, waypoints: trip.waypoints.map(slim), v: VERSION, at: now, routeOf };
      write();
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
    const stored = readStored<Stored | null>(TRIP_KEY, null);
    if (!stored) return undefined;
    const { v, at, routeOf, ...trip } = stored;
    const good =
      v === VERSION &&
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
