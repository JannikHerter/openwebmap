import type { FlowSegment, SourceStatus, TrafficEvent } from "@openwebmap/shared";
import type { Matcher } from "../matcher.ts";
import { CoordPool, type StoredCoords } from "../polyline.ts";
import { breathe } from "../turns.ts";

/** A source can assign the same speed record to several Valhalla edges. */
export interface EdgeSpeed {
  readonly speedKph: number;
  readonly freeFlowKph?: number;
  readonly closed?: boolean;
  /** Event or flow segment this speed came from (for debugging). */
  readonly origin: string;
}

/**
 * A flow segment as a snapshot keeps it: the road shape as compact `StoredCoords` instead of a
 * GeoJSON `Position[]` (tens of thousands of segments stay in memory between polls).
 */
export type SnapshotFlow = Omit<FlowSegment, "geometry"> & { coords: StoredCoords };

/** One per poll. Thousands of measurements often carry the same few timestamps. */
export function flowCompactor() {
  const lines = new CoordPool();
  const times = new Map<string, string>();
  return (s: FlowSegment): SnapshotFlow => {
    let measuredAt = times.get(s.measuredAt);
    if (measuredAt === undefined) {
      measuredAt = s.measuredAt;
      times.set(measuredAt, measuredAt);
    }
    return {
      id: s.id,
      source: s.source,
      speedKph: s.speedKph,
      freeFlowKph: s.freeFlowKph,
      level: s.level,
      measuredAt,
      roadClass: s.roadClass,
      coords: lines.add(s.geometry.coordinates),
    };
  };
}

export interface SourceSnapshot {
  events: TrafficEvent[];
  flow: SnapshotFlow[];
  edgeSpeeds: Map<number, EdgeSpeed>;
  itemCount: number;
  matchedCount: number;
  /** Ids of routing-relevant items that could not be matched (see SourceStatus). */
  unmatched: string[];
  /** The newest time in the data (epoch ms), if the publisher keeps it up to date. */
  dataAt?: number;
}

export interface SourceContext {
  userAgent: string;
  /** Omit for an in-memory replay. */
  stateDir?: string;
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
  /** Display only. Every notice has one explicit time window, even between daily polls. */
  timedNotices?: true;
  /** Only polled when `TRAFFIC_SOURCES` names it (its licence isn't confirmed), see `enabled.ts`. */
  optIn?: true;
  info: SourceInfo;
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

/**
 * Runs `fn` over items with a fixed number of parallel workers. Pauses now and then, so that
 * 65,000 items whose matches are all cached don't hold up requests.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const pause = breathe();
      if (pause) {
        await pause;
        continue; // the others may have taken the rest
      }
      const index = next++;
      results[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return results;
}
