// Request set for the Valhalla benchmark (scripts/bench/valhalla.ts): the requests the web app,
// the traffic service and the transit service send, built the same way as in
// apps/web/src/directions/valhalla.ts, routeDetails.ts, reach/isochrone.ts,
// apps/traffic/src/valhalla.ts and apps/transit/src/valhalla.ts. Pure functions; the
// trips are drawn from a seeded generator, so every run of a comparison sends the same set.

export type LngLat = [number, number];

export type Kind =
  | "car"
  | "car-exclude"
  | "trace-attributes"
  | "trace-lanes"
  | "traffic-match"
  | "bike"
  | "walk"
  | "isochrone"
  | "height"
  | "transit-walk-tree"
  | "transit-bike-tree"
  | "transit-matrix"
  | "transit-walk";

export interface BenchRequest {
  kind: Kind;
  /** Valhalla action, e.g. "route" → POST /route */
  action: string;
  body: Record<string, unknown>;
}

/** Share of each kind in the set (car trips bring their follow-ups: see buildFollowUps). */
export const MIX: Record<Kind, number> = {
  car: 0.16,
  "car-exclude": 0.08,
  "trace-attributes": 0.08,
  "trace-lanes": 0.05,
  // most of what Valhalla answers in production (2026-12-09: 15k of 22k requests in 96 h of
  // logs), and the most after a restart of the traffic service: it matches every feed again
  "traffic-match": 0.2,
  bike: 0.08,
  walk: 0.06,
  isochrone: 0.05,
  height: 0.04,
  // a public transport plan: a walking tree from the start and one to the destination,
  // the direct walk; with shared bikes or cars also bike trees and car matrices
  "transit-walk-tree": 0.1,
  "transit-bike-tree": 0.03,
  "transit-matrix": 0.03,
  "transit-walk": 0.04,
};

/**
 * Where people route: city centres in the four countries. Real trips cluster around cities
 * (the November benchmark drew uniformly random trips over all four countries, a worst case
 * for the page cache: docs/research/2026-11-cost-reduction.md).
 */
export interface City {
  name: string;
  at: LngLat;
  weight: number;
}

export const CITIES: City[] = [
  { name: "Berlin", at: [13.405, 52.52], weight: 8 },
  { name: "Hamburg", at: [9.993, 53.551], weight: 5 },
  { name: "München", at: [11.576, 48.137], weight: 5 },
  { name: "Köln", at: [6.96, 50.938], weight: 4 },
  { name: "Frankfurt", at: [8.682, 50.11], weight: 3 },
  { name: "Stuttgart", at: [9.18, 48.776], weight: 3 },
  { name: "Düsseldorf", at: [6.773, 51.227], weight: 3 },
  { name: "Leipzig", at: [12.374, 51.34], weight: 2 },
  { name: "Dortmund", at: [7.465, 51.514], weight: 2 },
  { name: "Essen", at: [7.012, 51.455], weight: 2 },
  { name: "Bremen", at: [8.807, 53.075], weight: 2 },
  { name: "Dresden", at: [13.737, 51.05], weight: 2 },
  { name: "Hannover", at: [9.732, 52.375], weight: 2 },
  { name: "Nürnberg", at: [11.077, 49.452], weight: 2 },
  { name: "Freiburg", at: [7.842, 47.999], weight: 1 },
  { name: "Rostock", at: [12.1, 54.092], weight: 1 },
  { name: "Kassel", at: [9.479, 51.312], weight: 1 },
  { name: "Erfurt", at: [11.029, 50.978], weight: 1 },
  { name: "Regensburg", at: [12.102, 49.013], weight: 1 },
  { name: "Kiel", at: [10.122, 54.323], weight: 1 },
  { name: "Saarbrücken", at: [6.997, 49.24], weight: 1 },
  { name: "Amsterdam", at: [4.9, 52.373], weight: 4 },
  { name: "Rotterdam", at: [4.479, 51.922], weight: 3 },
  { name: "Den Haag", at: [4.3, 52.08], weight: 2 },
  { name: "Utrecht", at: [5.121, 52.091], weight: 2 },
  { name: "Eindhoven", at: [5.478, 51.441], weight: 1 },
  { name: "Groningen", at: [6.567, 53.219], weight: 1 },
  { name: "Maastricht", at: [5.69, 50.851], weight: 1 },
  { name: "Brussel", at: [4.352, 50.847], weight: 3 },
  { name: "Antwerpen", at: [4.402, 51.219], weight: 2 },
  { name: "Gent", at: [3.722, 51.054], weight: 1 },
  { name: "Liège", at: [5.571, 50.633], weight: 1 },
  { name: "Luxembourg", at: [6.13, 49.611], weight: 1 },
];

/** mulberry32: small seeded PRNG, so a request set can be rebuilt exactly. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EARTH_M = 6_371_000;

export function distanceM(a: LngLat, b: LngLat): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** A point at a random bearing, `minM`–`maxM` away. */
export function offset(from: LngLat, minM: number, maxM: number, rand: () => number): LngLat {
  const d = minM + (maxM - minM) * rand();
  const bearing = 2 * Math.PI * rand();
  const dLat = (d * Math.cos(bearing)) / EARTH_M;
  const dLon = (d * Math.sin(bearing)) / (EARTH_M * Math.cos((from[1] * Math.PI) / 180));
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return [r(from[0] + (dLon * 180) / Math.PI), r(from[1] + (dLat * 180) / Math.PI)];
}

export function pickCity(
  rand: () => number,
  filter: (c: City) => boolean = () => true,
  cities: City[] = CITIES,
) {
  const pool = cities.filter(filter);
  const total = pool.reduce((s, c) => s + c.weight, 0);
  let x = rand() * total;
  for (const c of pool) {
    x -= c.weight;
    if (x <= 0) return c;
  }
  return pool[pool.length - 1] ?? cities[0];
}

/** A car trip like people search: mostly within a city or the region, some long ones. */
export function carTrip(rand: () => number, cities: City[] = CITIES): [LngLat, LngLat] {
  const city = pickCity(rand, undefined, cities);
  const from = offset(city?.at ?? [0, 0], 0, 6_000, rand);
  const r = rand();
  if (r < 0.5) return [from, offset(from, 2_000, 25_000, rand)];
  const far = r < 0.85 ? [30_000, 150_000] : [150_000, 600_000];
  const other = pickCity(
    rand,
    (c) => {
      const d = distanceM(c.at, city?.at ?? [0, 0]);
      return d >= (far[0] ?? 0) && d <= (far[1] ?? 0);
    },
    cities,
  );
  return [from, offset(other?.at ?? from, 0, 6_000, rand)];
}

const LOCATION = (p: LngLat) => ({ lon: p[0], lat: p[1], type: "break" });
const DIRECTIONS = { units: "kilometers", language: "de-DE" };
const LIVE_SPEEDS = ["freeflow", "constrained", "predicted", "current"];
const ELEVATION_INTERVAL_M = 30;

/** costingOptions("auto", defaults, live) of the web app. */
export const CAR_COSTING = {
  auto: { use_tolls: 0.5, use_highways: 0.5, use_ferry: 0.5, speed_types: LIVE_SPEEDS },
};

export function carRoute(trip: [LngLat, LngLat], exclude?: unknown[]): BenchRequest {
  return {
    kind: exclude ? "car-exclude" : "car",
    action: "route",
    body: {
      locations: trip.map(LOCATION),
      costing: "auto",
      costing_options: CAR_COSTING,
      directions_options: DIRECTIONS,
      ...(exclude ? { exclude_locations: exclude } : {}),
      alternates: 2,
      date_time: { type: 0 },
    },
  };
}

export function bikeRoute(rand: () => number, cities: City[] = CITIES): BenchRequest {
  const from = offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 5_000, rand);
  return {
    kind: "bike",
    action: "route",
    body: {
      locations: [from, offset(from, 1_000, 15_000, rand)].map(LOCATION),
      costing: "bicycle",
      costing_options: { bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid" } },
      directions_options: DIRECTIONS,
      alternates: 2,
      elevation_interval: ELEVATION_INTERVAL_M,
    },
  };
}

export function walkRoute(rand: () => number, cities: City[] = CITIES): BenchRequest {
  const from = offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 4_000, rand);
  return {
    kind: "walk",
    action: "route",
    body: {
      locations: [from, offset(from, 300, 4_000, rand)].map(LOCATION),
      costing: "pedestrian",
      costing_options: { pedestrian: { use_ferry: 0.5 } },
      directions_options: DIRECTIONS,
      alternates: 2,
      elevation_interval: ELEVATION_INTERVAL_M,
    },
  };
}

/** The reach panel: one contour of 10–30 minutes by car (live), bike or on foot. */
export function isochrone(rand: () => number, cities: City[] = CITIES): BenchRequest {
  const at = offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 5_000, rand);
  const r = rand();
  const costing = r < 0.5 ? "auto" : r < 0.8 ? "bicycle" : "pedestrian";
  const minutes = [10, 15, 20, 30][Math.floor(rand() * 4)] ?? 15;
  const options =
    costing === "auto"
      ? CAR_COSTING
      : costing === "bicycle"
        ? { bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid" } }
        : { pedestrian: { use_ferry: 0.5 } };
  return {
    kind: "isochrone",
    action: "isochrone",
    body: {
      locations: [{ lon: at[0], lat: at[1] }],
      costing,
      costing_options: options,
      contours: [{ time: minutes }],
      polygons: true,
      denoise: 0.3,
      generalize: 30,
      ...(costing === "auto" ? { date_time: { type: 0 } } : {}),
    },
  };
}

// the transit service's costing options (apps/transit/src/valhalla.ts, default speeds)
const TRANSIT_WALK = { pedestrian: { walking_speed: 1.2 * 3.6 } };
const TRANSIT_BIKE = { bicycle: { cycling_speed: 18, use_hills: 1, use_roads: 1 } };

/**
 * The transit service's shortest-path trees (`/expansion`, action "isochrone"): everything
 * within 15 minutes on foot of a plan's start (or, reversed, its destination), or by bike
 * around a sharing station. The answers are large (a 15 min bike tree in Berlin: ~60k edges).
 */
export function transitTree(rand: () => number, bike: boolean): BenchRequest {
  const at = offset(pickCity(rand)?.at ?? [0, 0], 0, 6_000, rand);
  return {
    kind: bike ? "transit-bike-tree" : "transit-walk-tree",
    action: "expansion",
    body: {
      locations: [{ lon: at[0], lat: at[1] }],
      costing: bike ? "bicycle" : "pedestrian",
      costing_options: bike ? TRANSIT_BIKE : TRANSIT_WALK,
      contours: [{ time: bike ? 10 + Math.floor(rand() * 6) : 15 }],
      action: "isochrone",
      reverse: rand() < 0.5,
      skip_opposites: bike,
      expansion_properties: ["duration", "distance", "edge_id", "pred_edge_id"],
      format: "pbf",
    },
  };
}

/** Car times from a shared car's spot to the stations around it (sources_to_targets). */
export function transitMatrix(rand: () => number, cities: City[] = CITIES): BenchRequest {
  const at = offset(pickCity(rand, undefined, cities)?.at ?? [0, 0], 0, 6_000, rand);
  const n = 5 + Math.floor(rand() * 20);
  const ll = (p: LngLat) => ({ lon: p[0], lat: p[1] });
  return {
    kind: "transit-matrix",
    action: "sources_to_targets",
    body: {
      sources: [ll(at)],
      targets: Array.from({ length: n }, () => ll(offset(at, 300, 8_000, rand))),
      costing: "auto",
      costing_options: {},
    },
  };
}

/** The direct walk of a plan, without directions (up to 30 minutes). */
export function transitWalk(rand: () => number): BenchRequest {
  const from = offset(pickCity(rand)?.at ?? [0, 0], 0, 6_000, rand);
  return {
    kind: "transit-walk",
    action: "route",
    body: {
      locations: [from, offset(from, 300, 2_000, rand)].map((p) => ({ lon: p[0], lat: p[1] })),
      costing: "pedestrian",
      costing_options: TRANSIT_WALK,
      directions_type: "none",
    },
  };
}

// --- polyline6 (Valhalla's `shape`) ---

export function decodePolyline(encoded: string, precision = 6): LngLat[] {
  const factor = 10 ** precision;
  const out: LngLat[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lon += next();
    out.push([lon / factor, lat / factor]);
  }
  return out;
}

export function encodePolyline(points: LngLat[], precision = 6): string {
  const factor = 10 ** precision;
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const put = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    while (x >= 0x20) {
      out += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>>= 5;
    }
    out += String.fromCharCode(x + 63);
  };
  for (const [lon, lat] of points) {
    const la = Math.round(lat * factor);
    const lo = Math.round(lon * factor);
    put(la - prevLat);
    put(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}

/** Cuts a shape into pieces of at most `maxM` (routeDetails.ts chunkShape, without densify). */
export function chunk(shape: LngLat[], maxM = 150_000): LngLat[][] {
  const out: LngLat[][] = [];
  let cur: LngLat[] = [];
  let len = 0;
  for (const p of shape) {
    const last = cur[cur.length - 1];
    if (last) len += distanceM(last, p);
    cur.push(p);
    if (len >= maxM) {
      out.push(cur);
      cur = [p];
      len = 0;
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/**
 * What follows a car route in the app and in the traffic service, built from its shape:
 * a reroute with a spot of the route excluded (our own alternatives, alternatives.ts), speed
 * limits (trace_attributes) and lanes (trace_route, OSRM format) for every 150 km piece, the
 * traffic service's map matching of a short stretch, and a height profile.
 */
export function buildFollowUps(
  trip: [LngLat, LngLat],
  shape: LngLat[],
  rand: () => number,
): BenchRequest[] {
  const out: BenchRequest[] = [];
  if (shape.length < 4) return out;
  const mid = shape[Math.floor(shape.length / 2)];
  const after = shape[Math.floor(shape.length / 2) + 1];
  if (mid && after) {
    const heading = Math.round(
      ((Math.atan2(after[0] - mid[0], after[1] - mid[1]) * 180) / Math.PI + 360) % 360,
    );
    out.push(carRoute(trip, [{ lon: mid[0], lat: mid[1], heading, heading_tolerance: 45 }]));
  }
  for (const piece of chunk(shape)) {
    const encoded = encodePolyline(piece);
    out.push({
      kind: "trace-attributes",
      action: "trace_attributes",
      body: {
        encoded_polyline: encoded,
        shape_match: "walk_or_snap",
        costing: "auto",
        filters: { attributes: ["edge.speed_limit", "edge.length"], action: "include" },
      },
    });
    out.push({
      kind: "trace-lanes",
      action: "trace_route",
      body: {
        encoded_polyline: encoded,
        shape_match: "walk_or_snap",
        costing: "auto",
        format: "osrm",
        directions_options: { language: "de-DE" },
      },
    });
  }
  // the traffic service: a feed's road stretch, 10–40 vertices of a real road (or, with
  // --traffic-cache, the real feeds' stretches: trafficMatch)
  out.push(trafficMatch(stretch(shape, rand)));
  // heights along up to 50 km of the route
  const piece = chunk(shape, 50_000)[0];
  if (piece)
    out.push({
      kind: "height",
      action: "height",
      body: { encoded_polyline: encodePolyline(piece), range: true, resample_distance: 30 },
    });
  return out;
}

/** 10–40 vertices somewhere along the shape */
export function stretch(shape: LngLat[], rand: () => number): LngLat[] {
  const n = Math.min(shape.length - 1, 10 + Math.floor(rand() * 30));
  const start = Math.floor(rand() * (shape.length - n));
  return shape.slice(start, start + n);
}

/** The traffic service's map matching of a feed's road stretch (apps/traffic/src/valhalla.ts). */
export function trafficMatch(shape: LngLat[]): BenchRequest {
  return {
    kind: "traffic-match",
    action: "trace_attributes",
    body: {
      shape: shape.map(([lon, lat]) => ({ lat, lon })),
      costing: "auto",
      shape_match: "map_snap",
      trace_options: { search_radius: 25, breakage_distance: 6000, interpolation_distance: 10 },
      filters: {
        attributes: [
          "edge.id",
          "edge.way_id",
          "edge.length",
          "edge.speed",
          "edge.speed_limit",
          "edge.road_class",
          "edge.use",
          "edge.begin_shape_index",
          "edge.end_shape_index",
          "shape",
        ],
        action: "include",
      },
    },
  };
}

/**
 * Picks requests so that each kind gets its share of MIX (a car trip brings more follow-ups
 * than the mix wants; the extras are dropped), then shuffles them, seeded.
 */
export function balance(pool: BenchRequest[], total: number, rand: () => number): BenchRequest[] {
  const byKind = new Map<Kind, BenchRequest[]>();
  for (const r of pool) byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);
  const out: BenchRequest[] = [];
  for (const [kind, share] of Object.entries(MIX) as Array<[Kind, number]>) {
    out.push(...(byKind.get(kind) ?? []).slice(0, Math.round(total * share)));
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a && b) {
      out[i] = b;
      out[j] = a;
    }
  }
  return out;
}

/** p-th percentile (0–100) of unsorted values, nearest rank. */
export function percentile(values: number[], p: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank] ?? Number.NaN;
}
