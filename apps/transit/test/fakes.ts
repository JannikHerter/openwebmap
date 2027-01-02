import { encodePolyline } from "@openwebmap/shared/polyline";
import { distanceM, type LatLon } from "../src/geo.ts";
import type {
  Departure,
  Motis,
  MotisLeg,
  MotisPlan,
  MotisStop,
  PlanOffset,
  Turn,
} from "../src/motis.ts";
import { type CompactExpansion, ExpansionTree } from "../src/tree.ts";
import { type Costing, Valhalla } from "../src/valhalla.ts";

/** Valhalla's expansion GeoJSON (only what we read). */
export interface ExpansionGeoJson {
  features: Array<{
    geometry: { coordinates: number[][] };
    properties: { duration: number; distance: number; edge_id: number; pred_edge_id: number };
  }>;
}

/** The same as `parseExpansion` reads from Valhalla's protocol buffers. */
export function compactFromGeoJson(json: ExpansionGeoJson): CompactExpansion {
  const fs = json.features;
  const n = fs.length;
  let total = 0;
  for (const f of fs) total += f.geometry.coordinates.length;
  const out: CompactExpansion = {
    n,
    off: new Int32Array(n + 1),
    coords: new Float64Array(total * 2),
    duration: new Float64Array(n),
    distance: new Float64Array(n),
    edgeId: new Float64Array(n),
    predId: new Float64Array(n),
  };
  let k = 0;
  for (let i = 0; i < n; i++) {
    const f = fs[i] as (typeof fs)[number];
    out.off[i] = k / 2;
    for (const c of f.geometry.coordinates) {
      out.coords[k++] = c[1] as number;
      out.coords[k++] = c[0] as number;
    }
    out.duration[i] = f.properties.duration;
    out.distance[i] = f.properties.distance;
    out.edgeId[i] = f.properties.edge_id;
    out.predId[i] = f.properties.pred_edge_id;
  }
  out.off[n] = k / 2;
  return out;
}

/**
 * A "star" network: one straight edge from the origin to each point (travelled the other
 * way in a reverse tree), at `speed`. Snapping a point gives distance/speed.
 */
export function starGeoJson(origin: LatLon, points: LatLon[], speed: number): ExpansionGeoJson {
  return {
    features: points.map((p, i) => {
      const d = distanceM(origin, p);
      // Valhalla lists geometry away from the origin in both directions
      const a = origin;
      const b = p;
      return {
        geometry: {
          coordinates: [
            [a.lon, a.lat],
            [b.lon, b.lat],
          ],
        },
        // pred: an id that is not in the tree, i.e. the edge starts (ends) at the origin
        properties: {
          duration: d / speed,
          distance: d,
          edge_id: 1000 + i,
          pred_edge_id: 70368744177663,
        },
      };
    }),
  };
}

/**
 * The same network with streets of at most `m` metres, one after the other, as real ones are. Only
 * those that begin within `maxS`.
 */
export function inPieces(
  { features }: ExpansionGeoJson,
  m: number,
  maxS = Number.POSITIVE_INFINITY,
): ExpansionGeoJson {
  let id = 1;
  return {
    features: features.flatMap(({ geometry, properties }) => {
      const [a, b] = geometry.coordinates as [[number, number], [number, number]];
      const n = Math.max(1, Math.ceil(properties.distance / m));
      const at = (k: number) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      const within = Math.min(n, Math.floor((maxS * n) / properties.duration) + 1);
      return Array.from({ length: within }, (_, k) => ({
        geometry: { coordinates: [at(k), at(k + 1)] },
        properties: {
          duration: (properties.duration * (k + 1)) / n,
          distance: (properties.distance * (k + 1)) / n,
          edge_id: id++,
          pred_edge_id: k ? id - 2 : properties.pred_edge_id,
        },
      }));
    }),
  };
}

/** That tree as Valhalla's protocol buffer (`format: "pbf"`), with fields we don't read. */
export function expansionPbf({ features }: ExpansionGeoJson): Uint8Array<ArrayBuffer> {
  const varint = (v: number): number[] =>
    v < 128 ? [v] : [(v % 128) + 128, ...varint(Math.floor(v / 128))];
  const bytes = (field: number, content: number[]) => [
    ...varint(field * 8 + 2),
    ...varint(content.length),
    ...content,
  ];
  const zigzag = (deg: number) => {
    const n = Math.round(deg * 1e6);
    return n < 0 ? -2 * n - 1 : 2 * n;
  };
  const list = (field: number, of: (p: (typeof features)[number]["properties"]) => number) =>
    bytes(
      field,
      features.flatMap((f) => varint(Math.round(of(f.properties)))),
    );
  const expansion = [
    ...list(2, (p) => p.duration),
    ...list(3, (p) => p.distance),
    ...list(5, (p) => p.edge_id),
    ...list(6, (p) => p.pred_edge_id),
    ...features.flatMap((f) =>
      bytes(
        7,
        bytes(
          1,
          f.geometry.coordinates.flatMap((c) => c.flatMap((deg) => varint(zigzag(deg)))),
        ),
      ),
    ),
  ];
  return new Uint8Array([...bytes(7, expansion), ...bytes(20, [8, 1]), 24, 1]);
}

export const star = (origin: LatLon, points: LatLon[], speed: number, reverse = false) =>
  new ExpansionTree(compactFromGeoJson(starGeoJson(origin, points, speed)), origin, reverse, 1.2);

const SPEED: Record<Costing, number> = { pedestrian: 1.2, wheelchair: 1.2, bicycle: 4.2, auto: 10 };

/**
 * A Valhalla whose trees are stars to `points`: only those within the time limit, or with `streetM`
 * all pieces that begin within it, as Valhalla lists a street that ends beyond the limit whole.
 */
export class FakeValhalla extends Valhalla {
  readonly points: LatLon[];
  calls: string[] = [];
  constructor(points: LatLon[]) {
    super({ baseUrl: "http://fake", walkSpeed: 1.2, bikeSpeed: 4.2 });
    this.points = points;
  }
  override async status(): Promise<{ tileset_last_modified?: number; version?: string }> {
    return { tileset_last_modified: 1, version: "fake" };
  }
  override async placements() {
    return [false];
  }
  /** Every point is on a street. */
  override async streetDistances(points: LatLon[]): Promise<Array<number | undefined>> {
    this.calls.push("streetDistances");
    return points.map(() => 0);
  }
  override async expansion(origin: LatLon, costing: Costing, maxSeconds: number, reverse = false) {
    this.calls.push(`expansion ${costing} ${reverse ? "rev" : "fwd"}`);
    const speed = SPEED[costing];
    const pts = this.points.filter((p) => {
      const d = distanceM(origin, p);
      return d > 0 && (this.streetM || d / speed <= maxSeconds);
    });
    const network = starGeoJson(origin, pts, speed);
    return new ExpansionTree(
      compactFromGeoJson(this.streetM ? inPieces(network, this.streetM, maxSeconds) : network),
      origin,
      reverse,
      1.2,
    );
  }
  /** Cuts the streets into pieces of this length. */
  streetM?: number;
  override async route(from: LatLon, to: LatLon, costing: Costing) {
    this.calls.push(`route ${costing}`);
    const d = distanceM(from, to);
    // a straight line through the middle, like Valhalla's polyline6 ([lon, lat] for the encoder)
    const mid: [number, number] = [(from.lon + to.lon) / 2, (from.lat + to.lat) / 2];
    return { timeS: d / SPEED[costing], distM: d, shape: encodePolyline([mid], 6) };
  }
  /** Walks (polylines) that have steps on them; `stepsEverywhere`: all of them. */
  steps = new Set<string>();
  stepsEverywhere = false;
  override async stepsOn(polyline: string) {
    this.calls.push("stepsOn");
    return this.stepsEverywhere || this.steps.has(polyline) ? [{ lat: 0, lon: 0 }] : [];
  }
  /** No way round steps, unless a test says otherwise. */
  override async routeAvoiding() {
    this.calls.push("routeAvoiding");
    return undefined;
  }
  override async matrix(sources: LatLon[], targets: LatLon[], costing: Costing) {
    this.calls.push(`matrix ${costing}`);
    return sources.map((s) =>
      targets.map((t) => ({ timeS: distanceM(s, t) / SPEED[costing], distM: distanceM(s, t) })),
    );
  }
}

/** A MOTIS that knows some stops and records the plan request. */
export class FakeMotis {
  readonly stops: MotisStop[];
  lastPlan?: { query: URLSearchParams; from: PlanOffset[]; to: PlanOffset[] };
  answer: (from: PlanOffset[], to: PlanOffset[]) => MotisPlan;
  constructor(stops: MotisStop[], answer: (from: PlanOffset[], to: PlanOffset[]) => MotisPlan) {
    this.stops = stops;
    this.answer = answer;
  }
  async stopsNear(p: LatLon, radiusM: number) {
    return this.stops.filter((s) => distanceM(p, s) <= radiusM);
  }
  async plan(
    query: URLSearchParams,
    from: PlanOffset[],
    to: PlanOffset[],
    _signal?: AbortSignal,
    _turn?: Turn,
  ): Promise<MotisPlan> {
    this.lastPlan = { query, from, to };
    return this.answer(from, to);
  }
  departures(query: URLSearchParams, departures: Departure[], to: PlanOffset[]) {
    return Promise.all(
      departures.map(async (d) => (await this.plan(query, d.fromOffsets, to)).itineraries),
    );
  }
  asMotis(): Motis {
    return this as unknown as Motis;
  }
}

/** A point `m` metres north / east of `p`. */
export function offset(p: LatLon, northM: number, eastM: number): LatLon {
  return {
    lat: p.lat + northM / 110_574,
    lon: p.lon + eastM / (111_320 * Math.cos((p.lat * Math.PI) / 180)),
  };
}

/** One public transport ride with a first and last mile, as returned by MOTIS. */
export function singleRidePlan(
  a: PlanOffset,
  b: PlanOffset,
  {
    access,
    ride,
    dep,
    arr,
    duration,
  }: { access: string; ride: string; dep: number; arr: number; duration: number },
): MotisPlan {
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  const leg = (
    mode: string,
    f: { name: string; stopId?: string },
    t: { name: string; stopId?: string },
    s: number,
    e: number,
  ): MotisLeg => ({
    mode,
    from: { ...f, lat: 0, lon: 0 },
    to: { ...t, lat: 0, lon: 0 },
    duration: (e - s) / 1000,
    startTime: iso(s),
    endTime: iso(e),
    scheduledStartTime: iso(s),
    scheduledEndTime: iso(e),
    realTime: false,
    legGeometry: { points: "", precision: 7, length: 0 },
  });
  return {
    direct: [],
    itineraries: [
      {
        duration,
        startTime: iso(dep - a.duration * 1000),
        endTime: iso(arr + b.duration * 1000),
        transfers: 0,
        legs: [
          leg(
            access,
            { name: "START" },
            { name: "A", stopId: a.stopId },
            dep - a.duration * 1000,
            dep,
          ),
          leg(ride, { name: "A", stopId: a.stopId }, { name: "B", stopId: b.stopId }, dep, arr),
          leg(
            "WALK",
            { name: "B", stopId: b.stopId },
            { name: "END" },
            arr,
            arr + b.duration * 1000,
          ),
        ],
      },
    ],
  };
}
