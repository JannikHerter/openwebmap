// What the serving load test (load.ts) sends: whole journeys through the gateway as the app
// makes them, drawn from a seed, so that two runs (today's data and a larger region's, or two
// memory limits) get the same questions. Pure functions; load.ts sends them.
import { roundLengths, roundRequests } from "../../../apps/geocoder/eval/bench.ts";
import { queryString } from "../../../apps/geocoder/eval/common.ts";
import {
  type BenchRequest,
  bikeRoute,
  type City,
  distanceM,
  isochrone,
  type LngLat,
  offset,
  pickCity,
  transitMatrix,
  walkRoute,
} from "../valhalla-requests.ts";

export type Stream = "route" | "match" | "plan" | "board" | "search" | "tile";

export interface Call {
  /** what the latency table groups by: "car 30-150 km", "plan far", "typing round" … */
  kind: string;
  /** the gateway's path, or (match) Valhalla's own: the traffic service asks it directly */
  path: string;
  direct?: boolean;
  body?: unknown;
  headers?: Record<string, string>;
}

/** One arrival: its calls start together (a typing round sends up to four). */
export interface Arrival {
  stream: Stream;
  kind: string;
  /** (trial) which request it is */
  name?: string;
  calls: Call[];
}

/**
 * Arrivals a minute at "1×": the busiest minutes of openwebmap.org's Valhalla on 2026-12-23,
 * 08:49–13:50 UTC, counted per action in its log (docs/research/2026-12-europe-one-box.md#load):
 * /route 57, /trace_route 17 (and as many /trace_attributes with it), /expansion 5 (two a plan),
 * /trace_attributes 282. `route` is routes and what the app asks with them. The rest isn't
 * logged and is derived from it, as that note says: a trip is ~6 route requests, so 57 of them
 * are ~10 trips a minute; each types two places (6 rounds each), and a session loads ~50 tiles.
 */
export const PER_MINUTE: Record<Stream, number> = {
  route: 57 + 17 + 17,
  match: 282 - 17,
  plan: 3,
  board: 3,
  search: 120,
  tile: 500,
};

const gateway = (r: BenchRequest, kind: string, headers?: Record<string, string>): Call => ({
  kind,
  path: `/api/route/${r.action}`,
  body: r.body,
  ...(headers ? { headers } : {}),
});

/** The distance classes of a car trip, so that a longer mix doesn't hide in one average. */
export function carKind(from: LngLat, to: LngLat): string {
  const km = distanceM(from, to) / 1000;
  if (km < 30) return "car < 30 km";
  if (km < 150) return "car 30-150 km";
  return km < 600 ? "car 150-600 km" : "car 600-1400 km";
}

/** Across several countries, up to what valhalla-limits.sh allows (1,500 km as the crow flies). */
export function longCarTrip(rand: () => number, cities: City[]): [LngLat, LngLat] | undefined {
  const a = pickCity(rand, undefined, cities);
  if (!a) return undefined;
  const far = (c: City) => {
    const d = distanceM(c.at, a.at);
    return d >= 600_000 && d <= 1_400_000;
  };
  if (!cities.some(far)) return undefined;
  const b = pickCity(rand, far, cities);
  return b && [offset(a.at, 0, 6_000, rand), offset(b.at, 0, 6_000, rand)];
}

/** A car route's requests (already built by valhalla-requests.ts) as calls of the app. */
export function routeCall(r: BenchRequest, trip?: [LngLat, LngLat]): Arrival {
  if (r.kind === "traffic-match")
    return arrival("match", {
      kind: "traffic match",
      path: `/${r.action}`,
      body: r.body,
      direct: true,
    });
  const names: Partial<Record<BenchRequest["kind"], string>> = {
    "trace-attributes": "speed limits",
    "trace-lanes": "lanes",
    "transit-matrix": "matrix",
  };
  const car = r.kind === "car" || r.kind === "car-exclude";
  return arrival("route", gateway(r, car && trip ? carKind(...trip) : (names[r.kind] ?? r.kind)));
}

const arrival = (stream: Stream, ...calls: Call[]): Arrival => ({
  stream,
  kind: calls[0]?.kind ?? "",
  calls,
});

export function otherRoutes(rand: () => number, cities: City[]): Arrival[] {
  return [
    routeCall(bikeRoute(rand, cities)),
    routeCall(walkRoute(rand, cities)),
    routeCall(isochrone(rand, cities)),
    routeCall(transitMatrix(rand, cities)),
  ];
}

const ll = (p: LngLat) => `${p[1]},${p[0]}`;

/**
 * A transit plan as the app asks (apps/web/src/transit/motis.ts, scripts/data/bench-transit.py):
 * 6 of 10 within a city, 3 to a city 30–300 km away, 1 to one 300–900 km away. Shares of our
 * own: no counts of plans by distance exist.
 */
export function plan(rand: () => number, cities: City[], time: string): Arrival {
  const city = pickCity(rand, undefined, cities);
  const at = city?.at ?? [0, 0];
  const from = offset(at, 0, 3_000, rand);
  const r = rand();
  const range = r < 0.6 ? undefined : r < 0.9 ? [30_000, 300_000] : [300_000, 900_000];
  const inRange = (c: City) => {
    const d = distanceM(c.at, at);
    return range !== undefined && d >= (range[0] ?? 0) && d <= (range[1] ?? 0);
  };
  const there = range && cities.some(inRange) ? pickCity(rand, inRange, cities) : undefined;
  const to = there ? offset(there.at, 0, 3_000, rand) : offset(from, 1_500, 5_000, rand);
  const kind = !there ? "plan in a city" : r < 0.9 ? "plan 30-300 km" : "plan 300-900 km";
  const query = new URLSearchParams({
    fromPlace: ll(from),
    toPlace: ll(to),
    arriveBy: "false",
    maxPreTransitTime: "900",
    maxPostTransitTime: "900",
    directModes: "WALK",
    maxDirectTime: "3600",
    language: "en",
    numItineraries: "5",
    searchWindow: "3600",
    detailedTransfers: "false",
    joinInterlinedLegs: "false",
    time,
  });
  return arrival("plan", { kind, path: `/api/transit/v6/plan?${query}` });
}

/** The departures around a point in a city's centre. */
export function board(rand: () => number, cities: City[], time: string): Arrival {
  const at = offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 1_500, rand);
  const query = new URLSearchParams({
    center: ll(at),
    radius: "300",
    n: "12",
    language: "en",
    time,
  });
  return arrival("board", { kind: "departures", path: `/api/transit/v6/stoptimes?${query}` });
}

/** Typing `text` near `at`: a round every other letter, as apps/geocoder/eval/bench.ts sends it. */
export function typing(text: string, at: LngLat): Arrival[] {
  const bias = {
    lon: at[0].toFixed(5),
    lat: at[1].toFixed(5),
    zoom: "12",
    location_bias_scale: "0.3",
  };
  const chars = [...text];
  return roundLengths(chars.length).map((n) =>
    arrival(
      "search",
      ...roundRequests(chars.slice(0, n).join(""), bias, "en").map((r) => ({
        kind: "typing round",
        path: `/api/search${r.path}?${queryString(r.params)}`,
      })),
    ),
  );
}

export function reverse(at: LngLat): Arrival {
  const path = `/api/search/reverse?lon=${at[0]}&lat=${at[1]}&lang=en`;
  return arrival("search", { kind: "reverse", path });
}

/** What someone types to find a reverse answer again: its street and number, or its name. */
export function typedText(p: {
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
}): string | undefined {
  const what = p.street && p.housenumber ? `${p.street} ${p.housenumber}` : (p.name ?? p.street);
  if (!what) return undefined;
  return p.city && p.city !== what ? `${what} ${p.city}` : what;
}

/**
 * A map tile: a range of the archive of a tile's size. The positions are spread over the whole
 * file, though people look at the same places: the worst case for the disk.
 */
export function tile(rand: () => number, fileBytes: number): Arrival {
  const size = 10_000 + Math.floor(rand() * 60_000);
  const from = Math.floor(rand() * Math.max(1, fileBytes - size));
  return arrival("tile", {
    kind: "map tile",
    path: "/tiles/basemap.pmtiles",
    headers: { range: `bytes=${from}-${from + size - 1}` },
  });
}

/**
 * When the arrivals of `seconds` come, in ms: independent of each other (a Poisson process per
 * stream) and of the answers. A slow server doesn't slow the questions down, as real people
 * don't wait for each other, so a queue shows up in the latency.
 */
export function schedule(
  rand: () => number,
  perMinute: Partial<Record<Stream, number>>,
  factor: number,
  seconds: number,
): Array<{ at: number; stream: Stream }> {
  const out: Array<{ at: number; stream: Stream }> = [];
  for (const [stream, n] of Object.entries(perMinute) as Array<[Stream, number]>) {
    const wait = () => (-Math.log(1 - rand()) * 60_000) / (n * factor);
    for (let t = wait(); t < seconds * 1000; t += wait()) out.push({ at: t, stream });
  }
  return out.sort((a, b) => a.at - b.at);
}
