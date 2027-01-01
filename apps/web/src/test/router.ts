import { encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LngLat } from "../lib/geo.ts";
import type { Routes } from "./app.tsx";
import { bodyOf } from "./drive.ts";

/**
 * A router for made-up trips: a straight line from stop to stop, whatever is asked, in
 * Valhalla's shape. For the tests about what the app asks and shows, not about real roads.
 */
export interface Straight {
  /** km/h, for the trip's time. */
  speed?: number;
  /** The lines (one per leg) instead of straight ones from stop to stop. */
  lines?: LngLat[][];
  /** Turns between a leg's start and its arrival. */
  turns?: object[];
  /** Heights every 30 m, by the sample's number; asked for only on foot and by bike. */
  heights?: (sample: number) => number;
  /** More of the trip's summary: `{ has_toll: true }`. */
  summary?: object;
}

export function straightTrip(stops: LngLat[], options: Straight = {}) {
  const { speed = 60, turns = [], heights, summary } = options;
  const lines = options.lines ?? stops.slice(1).map((to, i) => [stops[i] as LngLat, to]);
  const km = (line: LngLat[]) =>
    line.slice(1).reduce((sum, p, i) => sum + distanceM(line[i] as LngLat, p), 0) / 1000;
  const turn = (type: number, instruction: string, at: number, end: number, length: number) => ({
    ...{ type, instruction, length, time: (length / speed) * 3600 },
    ...{ begin_shape_index: at, end_shape_index: end },
  });
  const legs = lines.map((line) => {
    const [length, last] = [km(line), line.length - 1];
    return {
      shape: encodePolyline(line, 6),
      summary: { length, time: (length / speed) * 3600, admins: [{ country_code: "DE" }] },
      maneuvers: [
        turn(1, "Head out.", 0, last, length),
        ...turns,
        turn(4, "You have arrived.", last, last, 0),
      ],
      ...(heights && {
        elevation_interval: 30,
        elevation: Array.from({ length: Math.ceil((length * 1000) / 30) + 1 }, (_, i) =>
          heights(i),
        ),
      }),
    };
  });
  const length = legs.reduce((sum, leg) => sum + leg.summary.length, 0);
  return { legs, summary: { length, time: (length / speed) * 3600, ...summary } };
}

/** Where a request to the router goes: its stops. */
export const stopsOf = (body: { locations: { lon: number; lat: number }[] }) =>
  body.locations.map(({ lon, lat }): LngLat => [lon, lat]);

/** A track matched along the very line the app sent, all in one leg. */
export const followTrace =
  (options: Straight = {}) =>
  async (request: Request) => {
    const line = stopsOf({ locations: (await bodyOf(request)).shape });
    return { trip: straightTrip([], { ...options, lines: [line] }) };
  };

export const noPath = () => Response.json({ error_code: 442 }, { status: 400 });

/** The router for every trip (`answer` for one of its own), and nothing known along the way. */
export const straightRoutes = (
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request, as the test reads it
  answer?: Straight | ((body: any) => object),
): Routes => ({
  "/api/route/route": async (request) => {
    const body = await bodyOf(request);
    if (typeof answer === "function") return answer(body);
    // the search for alternatives and ways around closures: nothing better
    return body.exclude_locations ? noPath() : { trip: straightTrip(stopsOf(body), answer) };
  },
  "/api/route/trace_route": { matchings: [] },
  "/api/route/trace_attributes": { edges: [] },
  "/api/transit/v6/plan": { itineraries: [], direct: [] },
  "/api/traffic/v1/events/along": { type: "FeatureCollection", features: [] },
  "/api/traffic/v1/events": { type: "FeatureCollection", features: [] },
  "/api/traffic/v1/sources": { sources: [] },
});

/** What the app asked of a routing endpoint so far, oldest first. */
export const askedRouter = (app: { requests: Request[] }, endpoint = "route") =>
  Promise.all(app.requests.filter((r) => r.url.endsWith(`/api/route/${endpoint}`)).map(bodyOf));
