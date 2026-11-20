import {
  type BBox,
  bboxIntersects,
  bboxOfCoordinates,
  type EventsResponse,
  type FlowResponse,
  type FlowSegment,
  type SourceStatus,
  type TrafficEvent,
} from "@openwebmap/shared";
import { mergeEdgeSpeeds } from "./live-traffic.ts";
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

/** Events that change routes right now: active closures, penalties, jams, accidents. */
export function isRoutingRelevant(e: TrafficEvent): boolean {
  if (!e.active) return false;
  return e.blocking || e.penalized === true || e.kind === "jam" || e.kind === "accident";
}

/** In-memory view of everything the sources currently report. */
export class TrafficState {
  private readonly sources = new Map<string, SourceState>();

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
    opts: { activeOnly?: boolean; routingRelevantOnly?: boolean } = {},
  ): EventsResponse {
    const features: EventsResponse["features"] = [];
    for (const s of this.sources.values()) {
      for (const { item, bbox: b } of s.events) {
        if (bbox && !bboxIntersects(bbox, b)) continue;
        if (opts.activeOnly && !item.active) continue;
        if (opts.routingRelevantOnly && !isRoutingRelevant(item)) continue;
        const { geometry, ...properties } = item;
        features.push({ type: "Feature", id: item.id, geometry, properties });
      }
    }
    return { type: "FeatureCollection", features };
  }

  flow(bbox?: BBox, opts: { maxRoadClassRank?: number } = {}): FlowResponse {
    const features: FlowResponse["features"] = [];
    const maxRank = opts.maxRoadClassRank ?? 99;
    for (const s of this.sources.values()) {
      for (const { item, bbox: b } of s.flow) {
        if (bbox && !bboxIntersects(bbox, b)) continue;
        if (roadClassRank(item.roadClass) > maxRank) continue;
        const { geometry, ...properties } = item;
        features.push({ type: "Feature", id: item.id, geometry, properties });
      }
    }
    return { type: "FeatureCollection", features };
  }
}
