import type { Position, TrafficEvent } from "@openwebmap/shared";
import { type Crs, type Datex3Record, parseDatex3Record } from "../datex3.ts";
import type { MatchRequest } from "../matcher.ts";
import { lineLengthM, thinLine } from "../polyline.ts";
import type { MatchResult } from "../valhalla.ts";
import { fetchStream, streamRecords } from "../xml.ts";
import { closureEdges, needsMatch } from "./ndw-closures.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  mapConcurrent,
  type SourceContext,
  type SourceInfo,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Shared machinery for DATEX II v3 SituationPublication feeds with coordinates: fetch,
 * stream-parse, let the source classify each record, map-match what affects routing.
 */

export interface Classified {
  event: TrafficEvent;
  /** What to match, of a closure also while it is only planned (see `needsMatch`). */
  lines: Position[][];
  /** In force: "hard" = closed in routing, "soft" = heavy penalty (still routable). */
  closure?: "hard" | "soft";
  /** Assumed speed for a reported queue (capped at the road's own speed). */
  jamKph?: number;
  rampOnly: boolean;
  /**
   * Each line is in driving direction and closes only that direction (feeds that give every
   * closed direction its own line); otherwise the way back on the same road is closed too.
   */
  oneWay?: boolean;
  /** The lines lie on the road without a driving direction (see `closureEdges`). */
  maxSnapM?: number;
}

export type Classifier = (record: Datex3Record, now: number) => Classified | undefined;

export interface SituationSourceOptions {
  info: SourceInfo;
  url: string;
  classify: Classifier;
  defaultCrs?: Crs;
}

interface JamMatcher {
  match(req: MatchRequest): Promise<MatchResult | undefined>;
}

/** Edges of a queue, matched in the reported driving direction only. */
export async function jamEdges(
  item: Classified,
  matcher: JamMatcher,
): Promise<Map<number, EdgeSpeed>> {
  const out = new Map<number, EdgeSpeed>();
  const jamKph = item.jamKph;
  if (jamKph === undefined) return out;
  for (const line of item.lines) {
    const coords = thinLine(line, 15);
    const match = await matcher.match({ coords, expectedLengthM: lineLengthM(coords) });
    for (const edge of match?.edges ?? []) {
      out.set(edge.id, {
        speedKph: Math.min(jamKph, edge.speedKph),
        freeFlowKph: edge.speedLimitKph ?? edge.speedKph,
        origin: item.event.id,
      });
    }
  }
  return out;
}

export function createSituationSource(opts: SituationSourceOptions): TrafficSource {
  return {
    info: opts.info,
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const items: Classified[] = [];
      const stream = await fetchStream(opts.url, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situationRecord", (node) => {
        const record = parseDatex3Record(node, {
          now,
          ...(opts.defaultCrs ? { defaultCrs: opts.defaultCrs } : {}),
        });
        const item = record && opts.classify(record, now);
        if (item) items.push(item);
      });

      return applyItems(items, ctx, opts.info.id);
    },
  };
}

/**
 * The snapshot of classified items: their events, and the edges of what affects routing
 * (closures map-matched and closed or penalized, queues slowed down).
 */
export async function applyItems(
  items: Classified[],
  ctx: SourceContext,
  sourceId: string,
): Promise<SourceSnapshot> {
  const snapshot = emptySnapshot();
  snapshot.events = items.map((i) => i.event);
  snapshot.itemCount = items.length;
  let errors = 0;

  // (where each line closes only its own direction, the feed itself says which are closed)
  const planned = (i: Classified) => !i.closure && !i.oneWay && needsMatch(i.event);
  await mapConcurrent(
    items.filter((i) => i.closure || i.jamKph !== undefined || planned(i)),
    4,
    async (item) => {
      try {
        if (item.closure || planned(item)) {
          const result = await closureEdges(item, ctx.matcher, {
            oneWay: !!item.oneWay,
            ...(item.maxSnapM === undefined ? {} : { maxSnapM: item.maxSnapM }),
          });
          errors += result.errors;
          if (result.bothDirections) item.event.bothDirections = true;
          if (!item.closure) return;
          for (const [id, speed] of result.edges) {
            if (snapshot.edgeSpeeds.get(id)?.closed) continue;
            snapshot.edgeSpeeds.set(id, speed);
          }
          if (result.applied) snapshot.matchedCount++;
          else snapshot.unmatched.push(item.event.id);
          return;
        }
        const edges = await jamEdges(item, ctx.matcher);
        for (const [id, speed] of edges) {
          const prev = snapshot.edgeSpeeds.get(id);
          if (prev && (prev.closed || prev.speedKph <= speed.speedKph)) continue;
          snapshot.edgeSpeeds.set(id, speed);
        }
        if (edges.size) snapshot.matchedCount++;
        else snapshot.unmatched.push(item.event.id);
      } catch {
        errors++;
      }
    },
  );
  if (errors) ctx.log(`${sourceId}: ${errors} map-matching requests failed`);
  return snapshot;
}

const DAY_MS = 86_400_000;

/** Duration of a record: start → end, or start → now for open-ended records. */
export function durationMs(record: Datex3Record, now: number): number {
  const start = Date.parse(record.startsAt ?? "");
  const end = Date.parse(record.endsAt ?? "");
  if (!Number.isFinite(start)) return Number.POSITIVE_INFINITY;
  return (Number.isFinite(end) ? end : now) - start;
}

export const days = (n: number) => n * DAY_MS;

/** Event kind of a DATEX II v3 record. */
export function kindOf(record: Pick<Datex3Record, "type" | "subtype">): TrafficEvent["kind"] {
  switch (record.type) {
    case "MaintenanceWorks":
    case "ConstructionWorks":
      return "roadworks";
    case "RoadOrCarriagewayOrLaneManagement":
      return record.subtype === "roadClosed" || record.subtype === "carriagewayClosures"
        ? "closure"
        : "roadworks";
    case "AbnormalTraffic":
      return record.subtype === "slowTraffic" || record.subtype === "heavyTraffic"
        ? "slow-traffic"
        : "jam";
    case "Accident":
      return "accident";
    case "VehicleObstruction":
    case "GeneralObstruction":
    case "AnimalPresenceObstruction":
    case "EquipmentOrSystemFault":
    case "NonWeatherRelatedRoadConditions":
    case "WeatherRelatedRoadConditions":
      return "hazard";
    default:
      return "other";
  }
}

/**
 * Assumed speed in a reported queue. The feeds give the queue length but no speed; these
 * values only need to be slow enough for the router to prefer a clear alternative.
 */
export function jamSpeedKph(record: Pick<Datex3Record, "type" | "subtype">): number | undefined {
  if (record.type !== "AbnormalTraffic") return undefined;
  switch (record.subtype) {
    case "stationaryTraffic":
      return 10;
    case "queuingTraffic":
      return 20;
    case "slowTraffic":
      return 40;
    default:
      return undefined;
  }
}

const RAMPS = new Set(["entrySlipRoad", "exitSlipRoad", "connectingCarriageway"]);

export const rampOnly = (record: Datex3Record) =>
  record.carriageways.length > 0 && record.carriageways.every((c) => RAMPS.has(c));

/** Point or first line of a record as event geometry. */
export function geometryOf(record: Datex3Record): TrafficEvent["geometry"] | undefined {
  const line = record.lines[0];
  if (line) return { type: "LineString", coordinates: line };
  if (record.point) return { type: "Point", coordinates: record.point };
  return undefined;
}
