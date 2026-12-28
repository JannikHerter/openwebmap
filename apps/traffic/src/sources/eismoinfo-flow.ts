import { type FlowSegment, flowLevel, type Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { lks94ToWgs84 } from "@openwebmap/shared/projections";
import type { Matcher } from "../matcher.ts";
import { connectedParts, splitFlow } from "../valhalla.ts";
import { MIN_FLOW_PER_H } from "./cita-flow.ts";
import { addSlowEdge, referenceSpeed } from "./detectors.ts";
import {
  emptySnapshot,
  flowCompactor,
  forEachConcurrent,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Traffic counters on Lithuania's state roads (AB Via Lietuva, eismoinfo.lt): ~890 counters, each
 * with the mean speed and the vehicles of the last 15 minutes per direction and the start and end
 * (LKS-94) of the ~1 km of road it stands for. JSON, no registration, CC BY 4.0.
 * https://data.gov.lt/datasets/1249/
 *
 * Quirks (2026-12-23):
 * - Start and end are ordered by the road's kilometres in both directions. FORWARD drives that
 *   way, BACKWARD the other. On motorways each has its own carriageway's coordinates.
 * - A third of the counters (type "ANAK") count but don't measure speed: `averageSpeed` 0 with
 *   vehicles is no jam. Others haven't reported for days, or never (`date`).
 * - `winterSpeed`/`summerSpeed` are the road class's limits, not the place's: 90 at a counter in a
 *   village. A slow-down is measured against the lowest limit there is: these two and OSM's on
 *   the stretch. A counter at the edge of a village then doesn't slow the road outside it.
 */

const URL = "https://eismoinfo.lt/traffic-intensity-service";
/** The 15 minutes the values cover, and up to 30 until they are published. */
const MAX_AGE_MS = 45 * 60_000;
/** Start and end lie on the road (median 0.5 m, 99 % within 9 m). */
const MATCH_OPTIONS = { searchRadiusM: 20, breakageDistanceM: 6000 };

interface RoadSegment {
  direction?: string;
  winterSpeed?: number | null;
  summerSpeed?: number | null;
  numberOfVehicles?: number | null;
  averageSpeed?: number | null;
  startX?: number | null;
  startY?: number | null;
  endX?: number | null;
  endY?: number | null;
}

export interface EismoinfoCounter {
  id: number;
  date?: string | null;
  timeInterval?: number | null;
  roadSegments?: RoadSegment[] | null;
}

export interface CounterStretch {
  id: string;
  /** Start and end in driving direction. */
  coords: [Position, Position];
  speedKph: number;
  /** The road class's limit, the lower of winter's and summer's. */
  limitKph?: number;
  measuredAt: string;
}

/** The directions of a counter with a current speed from enough vehicles. */
export function parseCounter(c: EismoinfoCounter, now: number): CounterStretch[] {
  const at = Date.parse(c.date ?? "");
  if (!(now - at <= MAX_AGE_MS)) return [];
  const minVehicles = (MIN_FLOW_PER_H * (c.timeInterval ?? 15)) / 60;
  return (c.roadSegments ?? []).flatMap((s) => {
    if (s.direction !== "FORWARD" && s.direction !== "BACKWARD") return [];
    if (!s.averageSpeed || !((s.numberOfVehicles ?? 0) >= minVehicles)) return [];
    if (!s.startX || !s.startY || !s.endX || !s.endY) return [];
    const start = lks94ToWgs84(s.startX, s.startY);
    const end = lks94ToWgs84(s.endX, s.endY);
    const limits = [s.winterSpeed, s.summerSpeed].filter((v): v is number => !!v);
    return [
      {
        id: `eismoinfo-flow:${c.id}:${s.direction === "FORWARD" ? 1 : 2}`,
        coords: s.direction === "FORWARD" ? [start, end] : [end, start],
        speedKph: s.averageSpeed,
        ...(limits.length ? { limitKph: Math.min(...limits) } : {}),
        measuredAt: new Date(at).toISOString(),
      },
    ];
  });
}

export async function counterSnapshot(
  stretches: readonly CounterStretch[],
  matcher: Pick<Matcher, "match">,
): Promise<SourceSnapshot & { matchErrors: number }> {
  const snapshot = { ...emptySnapshot(), matchErrors: 0 };
  snapshot.itemCount = stretches.length;
  const compactFlow = flowCompactor();
  await forEachConcurrent(stretches, 8, async (s) => {
    let match: Awaited<ReturnType<typeof matcher.match>>;
    try {
      match = await matcher.match({
        coords: s.coords,
        options: MATCH_OPTIONS,
        expectedLengthM: distanceM(...s.coords),
      });
    } catch {
      snapshot.matchErrors++;
      return;
    }
    if (!match?.edges.length) return;
    snapshot.matchedCount++;
    const freeFlowKph = Math.min(...match.edges.map((e) => referenceSpeed(e, s.limitKph)));
    const segment: FlowSegment = {
      id: s.id,
      source: "eismoinfo-flow",
      speedKph: Math.round(s.speedKph),
      freeFlowKph,
      level: flowLevel(s.speedKph, freeFlowKph),
      measuredAt: s.measuredAt,
      geometry: { type: "LineString", coordinates: match.shape },
    };
    const roadClass = match.edges[0]?.roadClass;
    if (roadClass) segment.roadClass = roadClass;
    for (const part of splitFlow(segment, connectedParts(match)))
      snapshot.flow.push(compactFlow(part));
    for (const edge of match.edges)
      addSlowEdge(snapshot.edgeSpeeds, edge, s.speedKph, freeFlowKph, s.id);
  });
  return snapshot;
}

export function createEismoinfoFlowSource(): TrafficSource {
  return {
    info: {
      id: "eismoinfo-flow",
      name: "Eismoinfo – eismo intensyvumas",
      country: "LT",
      publisher: "AB Via Lietuva",
      license: "CC BY 4.0",
      attribution: "AB Via Lietuva, eismoinfo.lt (CC BY 4.0)",
      homepage: "https://data.gov.lt/datasets/1249/",
      provides: ["flow"],
      // new values every 15 minutes
      pollIntervalS: 600,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const res = await fetch(URL, {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`GET ${URL} -> HTTP ${res.status}`);
      const counters = (await res.json()) as EismoinfoCounter[];
      if (!Array.isArray(counters)) throw new Error("eismoinfo-flow: no list of counters");
      const now = ctx.now();
      const stretches = counters.flatMap((c) => parseCounter(c, now));
      const { matchErrors, ...result } = await counterSnapshot(stretches, ctx.matcher);
      if (matchErrors) ctx.log(`eismoinfo-flow: ${matchErrors} map-matching requests failed`);
      return result;
    },
  };
}
