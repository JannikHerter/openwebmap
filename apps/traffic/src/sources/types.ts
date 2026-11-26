import type { FlowSegment, SourceStatus, TrafficEvent } from "@openwebmap/shared";
import type { Matcher } from "../matcher.ts";
import { type Coords, toCoords } from "../polyline.ts";

/** Live speed a source wants applied to one Valhalla edge. */
export interface EdgeSpeed {
  speedKph: number;
  freeFlowKph?: number;
  closed?: boolean;
  /** Event or flow segment this speed came from (for debugging). */
  origin: string;
}

/**
 * A flow segment as a snapshot keeps it: the road shape as compact `Coords` instead of a
 * GeoJSON `Position[]` (tens of thousands of segments stay in memory between polls).
 */
export type SnapshotFlow = Omit<FlowSegment, "geometry"> & { coords: Coords };

/** Coordinates are 2D: `[lon, lat]`; a third value (altitude) would be dropped. */
export function compactFlow({ geometry, ...rest }: FlowSegment): SnapshotFlow {
  return { ...rest, coords: toCoords(geometry.coordinates) };
}

export interface SourceSnapshot {
  events: TrafficEvent[];
  flow: SnapshotFlow[];
  edgeSpeeds: Map<number, EdgeSpeed>;
  itemCount: number;
  matchedCount: number;
  /** Ids of routing-relevant items that could not be matched (see SourceStatus). */
  unmatched: string[];
}

export interface SourceContext {
  userAgent: string;
  matcher: Matcher;
  log: (msg: string) => void;
  now: () => number;
}

export type SourceInfo = Omit<
  SourceStatus,
  | "lastSuccessAt"
  | "lastAttemptAt"
  | "lastError"
  | "itemCount"
  | "matchedCount"
  | "unmatchedCount"
  | "unmatchedSample"
>;

export interface TrafficSource {
  info: SourceInfo;
  /** Not started by TRAFFIC_SOURCES=all; must be named explicitly (e.g. licence unclear). */
  optIn?: boolean;
  poll(ctx: SourceContext): Promise<SourceSnapshot>;
}

/**
 * When a report last changed: the feed's own version time if it has a valid one, else now
 * (the state keeps the first-seen time while the report stays the same, see TrafficState).
 */
export function reportTime(version: string | undefined, now: number): string {
  const t = Date.parse(version ?? "");
  return new Date(Number.isFinite(t) && t <= now ? t : now).toISOString();
}

export function emptySnapshot(): SourceSnapshot {
  return {
    events: [],
    flow: [],
    edgeSpeeds: new Map(),
    itemCount: 0,
    matchedCount: 0,
    unmatched: [],
  };
}

/** Runs `fn` over items with a fixed number of parallel workers. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}
