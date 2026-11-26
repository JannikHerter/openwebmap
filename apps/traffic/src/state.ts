import {
  type BBox,
  bboxIntersects,
  bboxOfCoordinates,
  type EventsResponse,
  FLOW_LEVELS,
  type FlowSegment,
  type FlowShapesResponse,
  type FlowSpeed,
  type FlowSpeedsResponse,
  type LineStringGeometry,
  type PointGeometry,
  type Position,
  type SourceStatus,
  type TrafficEvent,
} from "@openwebmap/shared";
import type { LineIndex } from "./along.ts";
import { mergeEdgeSpeeds } from "./live-traffic.ts";
import { thinLine } from "./polyline.ts";
import type { EdgeSpeed, SourceSnapshot, TrafficSource } from "./sources/types.ts";

interface Indexed<T> {
  item: T;
  bbox: BBox;
}

interface SourceState {
  source: TrafficSource;
  status: SourceStatus;
  snapshot?: SourceSnapshot;
  snapshotAt?: number;
  events: Array<Indexed<TrafficEvent>>;
  flow: Array<Indexed<FlowSegment>>;
}

/** Valhalla road classes from most to least important. */
const ROAD_CLASS_RANK: Record<string, number> = {
  motorway: 0,
  trunk: 1,
  primary: 2,
  secondary: 3,
  tertiary: 4,
  unclassified: 5,
  residential: 6,
  service_other: 7,
};

export function roadClassRank(roadClass: string | undefined): number {
  return roadClass === undefined ? 5 : (ROAD_CLASS_RANK[roadClass] ?? 7);
}

/** ~1 m precision is plenty for display and keeps JSON small. */
const round5 = ([x, y]: Position): Position => [
  Math.round(x * 1e5) / 1e5,
  Math.round(y * 1e5) / 1e5,
];

/** ~10 m: under a pixel at the zooms where lines are thinned (below 14). */
const round4 = ([x, y]: Position): Position => [
  Math.round(x * 1e4) / 1e4,
  Math.round(y * 1e4) / 1e4,
];

/** ~100 m: under a pixel below zoom 10, where lines are thinned to 150 m and more. */
const round3 = ([x, y]: Position): Position => [
  Math.round(x * 1e3) / 1e3,
  Math.round(y * 1e3) / 1e3,
];

/** Decimal places kept for a thinning distance (see round3 … round5). */
export const flowPrecision = (simplifyM: number) => (simplifyM >= 150 ? 3 : simplifyM > 0 ? 4 : 5);

interface FlowOptions {
  maxRoadClassRank?: number;
  simplifyM?: number;
}

function midpoint(g: LineStringGeometry | PointGeometry): PointGeometry {
  if (g.type === "Point") return g;
  const c = g.coordinates[Math.floor(g.coordinates.length / 2)] ?? g.coordinates[0] ?? [0, 0];
  return { type: "Point", coordinates: round5(c) };
}

/** The fields of an event the map's styling and filters use (`brief` lists). */
const BRIEF_KEYS = [
  "id",
  "source",
  "kind",
  "active",
  "blocking",
  "penalized",
  "notPlaced",
  "measure",
] as const;

export type BriefEvent = Pick<TrafficEvent, (typeof BRIEF_KEYS)[number]>;

function briefOf(e: TrafficEvent): BriefEvent {
  const out: Record<string, unknown> = {};
  for (const k of BRIEF_KEYS) if (e[k] !== undefined) out[k] = e[k];
  return out as BriefEvent;
}

/** Events that change routes right now: active closures, penalties, jams, accidents. */
export function isRoutingRelevant(e: TrafficEvent): boolean {
  if (!e.active) return false;
  return e.blocking || e.penalized === true || e.kind === "jam" || e.kind === "accident";
}

/**
 * Whether roadworks or a closure can be in place at `at` (epoch ms), going by its overall
 * schedule. Without a start time only sites that are active now count.
 */
export function plannedAt(
  e: Pick<TrafficEvent, "kind" | "active" | "startsAt" | "endsAt">,
  at: number,
): boolean {
  if (e.kind !== "roadworks" && e.kind !== "closure") return false;
  const start = Date.parse(e.startsAt ?? "");
  const end = Date.parse(e.endsAt ?? "");
  if (Number.isFinite(end) && at > end) return false;
  return Number.isFinite(start) ? at >= start : e.active;
}

function sameReport(a: TrafficEvent, b: TrafficEvent): boolean {
  return JSON.stringify({ ...a, updatedAt: "" }) === JSON.stringify({ ...b, updatedAt: "" });
}

/** In-memory view of everything the sources currently report. */
export class TrafficState {
  private readonly sources = new Map<string, SourceState>();
  /** Short numeric ids for flow segments, stable for the life of the process. */
  private readonly segmentIds = new Map<string, number>();
  /** Identifies this run: segment ids from another run mean nothing. */
  readonly epoch = Math.random().toString(36).slice(2, 10);

  register(source: TrafficSource): void {
    this.sources.set(source.info.id, {
      source,
      status: { ...source.info, itemCount: 0, matchedCount: 0 },
      events: [],
      flow: [],
    });
  }

  markAttempt(id: string, at: number): void {
    const s = this.sources.get(id);
    if (s) s.status.lastAttemptAt = new Date(at).toISOString();
  }

  markError(id: string, error: Error): void {
    const s = this.sources.get(id);
    if (s) s.status.lastError = error.message;
  }

  update(id: string, snapshot: SourceSnapshot, at: number): void {
    const s = this.sources.get(id);
    if (!s) return;
    // A report the feed sends again unchanged keeps its time: "updated 2 min ago" on a closure
    // that has been there for a year would be wrong (feeds without version times, Autobahn).
    const before = new Map(s.events.map(({ item }) => [item.id, item]));
    // only what reached the router may be shown as "avoided by routing"
    const unmatched = new Set(snapshot.unmatched);
    for (const event of snapshot.events) {
      if (unmatched.has(event.id) && (event.blocking || event.penalized)) {
        event.blocking = false;
        delete event.penalized;
        event.notPlaced = true;
      }
      const old = before.get(event.id);
      if (old && old.updatedAt < event.updatedAt && sameReport(old, event))
        event.updatedAt = old.updatedAt;
    }
    s.snapshot = snapshot;
    s.snapshotAt = at;
    s.events = snapshot.events.map((item) => ({
      item,
      bbox: bboxOfCoordinates(
        item.geometry.type === "Point" ? [item.geometry.coordinates] : item.geometry.coordinates,
      ),
    }));
    s.flow = snapshot.flow.map((item) => ({
      item,
      bbox: bboxOfCoordinates(item.geometry.coordinates),
    }));
    s.status.lastSuccessAt = new Date(at).toISOString();
    s.status.itemCount = snapshot.itemCount;
    s.status.matchedCount = snapshot.matchedCount;
    s.status.unmatchedCount = snapshot.unmatched.length;
    s.status.unmatchedSample = snapshot.unmatched.slice(0, 20);
    delete s.status.lastError;
  }

  /** Drops data of sources that failed to update for too long. */
  expire(now: number): void {
    for (const s of this.sources.values()) {
      const maxAge = s.status.pollIntervalS * 1000 * 4;
      if (s.snapshotAt !== undefined && now - s.snapshotAt > maxAge) {
        delete s.snapshot;
        delete s.snapshotAt;
        s.events = [];
        s.flow = [];
      }
    }
  }

  /**
   * Forgets all per-edge speeds (keeps events for display). After a graph rebuild the edge
   * ids of the current snapshots point at unrelated roads; the next polls match again.
   */
  dropEdgeSpeeds(): void {
    for (const s of this.sources.values()) if (s.snapshot) s.snapshot.edgeSpeeds = new Map();
  }

  edgeSpeeds(): Map<number, EdgeSpeed> {
    const maps: Array<Map<number, EdgeSpeed>> = [];
    for (const s of this.sources.values()) if (s.snapshot) maps.push(s.snapshot.edgeSpeeds);
    return mergeEdgeSpeeds(maps);
  }

  statuses(): SourceStatus[] {
    return [...this.sources.values()].map((s) => s.status);
  }

  events(
    bbox?: BBox,
    opts: {
      activeOnly?: boolean;
      routingRelevantOnly?: boolean;
      pointsOnly?: boolean;
      /** Only roadworks and closures scheduled for this time (epoch ms). */
      plannedAt?: number;
      /**
       * What the map draws, without texts (see `BriefEvent`): titles and descriptions are most
       * of the bytes, and the popup loads them for the one event clicked (`event(id)`).
       */
      brief?: boolean;
      /** Drop line vertices closer than this (metres), as for flow shapes. */
      simplifyM?: number;
    } = {},
  ): EventsResponse {
    const features: EventsResponse["features"] = [];
    const simplifyM = opts.simplifyM ?? 0;
    const round = [round3, round4, round5][flowPrecision(simplifyM) - 3] ?? round5;
    for (const s of this.sources.values()) {
      for (const { item, bbox: b } of s.events) {
        if (bbox && !bboxIntersects(bbox, b)) continue;
        if (opts.activeOnly && !item.active) continue;
        if (opts.routingRelevantOnly && !isRoutingRelevant(item)) continue;
        if (opts.plannedAt !== undefined && !plannedAt(item, opts.plannedAt)) continue;
        const { geometry, ...properties } = item;
        // zoomed out, an icon is all the map can show: send its point, not the line
        const shape: EventsResponse["features"][number]["geometry"] = opts.pointsOnly
          ? midpoint(geometry)
          : simplifyM > 0 && geometry.type === "LineString"
            ? {
                type: "LineString",
                coordinates: thinLine(geometry.coordinates, simplifyM).map(round),
              }
            : geometry;
        // brief: the id once (MapLibre ignores string feature ids anyway), and no update
        // time, which changes with each poll and would defeat the ETag
        features.push(
          opts.brief
            ? {
                type: "Feature",
                geometry: shape,
                properties: briefOf(item) as EventsResponse["features"][number]["properties"],
              }
            : { type: "Feature", id: item.id, geometry: shape, properties },
        );
      }
    }
    return { type: "FeatureCollection", features };
  }

  /**
   * Events in full with a point near a line (a route): what "traffic on this route" needs,
   * without the rest of the route's bounding box.
   */
  eventsAlong(
    index: LineIndex,
    opts: { activeOnly?: boolean; plannedAt?: number } = {},
  ): EventsResponse {
    const features: EventsResponse["features"] = [];
    for (const s of this.sources.values())
      for (const { item, bbox: b } of s.events) {
        if (!bboxIntersects(index.bbox, b)) continue;
        if (opts.activeOnly && !item.active) continue;
        if (opts.plannedAt !== undefined && !plannedAt(item, opts.plannedAt)) continue;
        const g = item.geometry;
        const points = g.type === "Point" ? [g.coordinates] : g.coordinates;
        if (!points.some((p) => index.near(p))) continue;
        const { geometry, ...properties } = item;
        features.push({ type: "Feature", id: item.id, geometry, properties });
      }
    return { type: "FeatureCollection", features };
  }

  /** One event in full (for the popup of a brief event), or undefined when it is gone. */
  event(id: string): EventsResponse["features"][number] | undefined {
    for (const s of this.sources.values())
      for (const { item } of s.events)
        if (item.id === id) {
          const { geometry, ...properties } = item;
          return { type: "Feature", id: item.id, geometry, properties };
        }
    return undefined;
  }

  private segmentId(id: string): number {
    let n = this.segmentIds.get(id);
    if (n === undefined) {
      n = this.segmentIds.size + 1;
      this.segmentIds.set(id, n);
    }
    return n;
  }

  private *flowInView(bbox: BBox | undefined, opts: FlowOptions) {
    const maxRank = opts.maxRoadClassRank ?? 99;
    for (const s of this.sources.values()) {
      for (const { item, bbox: b } of s.flow) {
        if (bbox && !bboxIntersects(bbox, b)) continue;
        if (roadClassRank(item.roadClass) > maxRank) continue;
        yield item;
      }
    }
  }

  /** Road shapes of the flow segments in view (see `FlowShapesResponse`). */
  flowShapes(bbox?: BBox, opts: FlowOptions = {}): FlowShapesResponse {
    const simplifyM = opts.simplifyM ?? 0;
    const round = [round3, round4, round5][flowPrecision(simplifyM) - 3] ?? round5;
    const features: FlowShapesResponse["features"] = [];
    for (const item of this.flowInView(bbox, opts)) {
      const coordinates = (
        simplifyM > 0 ? thinLine(item.geometry.coordinates, simplifyM) : item.geometry.coordinates
      ).map(round);
      features.push({
        type: "Feature",
        id: this.segmentId(item.id),
        geometry: { type: "LineString", coordinates },
        properties: { source: item.source },
      });
    }
    return { type: "FeatureCollection", epoch: this.epoch, features };
  }

  /** Current speeds of the same segments as `flowShapes` (see `FlowSpeedsResponse`). */
  flowSpeeds(bbox?: BBox, opts: FlowOptions = {}): FlowSpeedsResponse {
    const speeds: FlowSpeed[] = [];
    const measuredAt: FlowSpeedsResponse["measuredAt"] = {};
    for (const item of this.flowInView(bbox, opts)) {
      const level = FLOW_LEVELS.indexOf(item.level as (typeof FLOW_LEVELS)[number]);
      if (level < 0) continue;
      speeds.push([
        this.segmentId(item.id),
        Math.round(item.speedKph),
        Math.round(item.freeFlowKph ?? 0),
        level,
      ]);
      const newest = measuredAt[item.source];
      if (!newest || item.measuredAt > newest) measuredAt[item.source] = item.measuredAt;
    }
    return { epoch: this.epoch, speeds, measuredAt };
  }
}
