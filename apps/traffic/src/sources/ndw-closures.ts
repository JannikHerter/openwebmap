import type { Position, TrafficEvent } from "@openwebmap/shared";
import type { MatchRequest } from "../matcher.ts";
import { lineLengthM, thinLine } from "../polyline.ts";
import type { MatchedEdge, MatchResult } from "../valhalla.ts";
import {
  child,
  childrenNamed,
  descendants,
  fetchStream,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  mapConcurrent,
  reportTime,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * NDW temporary traffic measures — closures (Netherlands), DATEX II v3 SituationPublication.
 * https://opendata.ndw.nu/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz
 *
 * Locations are GML LineStrings ("lat lon lat lon ..."), so no location tables are needed.
 */

const URL = "https://opendata.ndw.nu/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz";

export const BLOCKING_TYPES = new Set(["carriagewayClosures", "roadClosed"]);
export const RAMPS = new Set(["entrySlipRoad", "exitSlipRoad"]);

export interface NdwClosure {
  event: TrafficEvent;
  /** All linear locations of the record (each matched separately). */
  lines: Position[][];
  rampOnly: boolean;
  /** The speed of a penalized one (not blocking), if not `PENALTY_SPEED_KPH`. */
  penaltyKph?: number;
}

export function parsePosList(text: string | undefined): Position[] {
  if (!text) return [];
  const n = text.trim().split(/\s+/).map(Number);
  const out: Position[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) {
    const lat = n[i] as number;
    const lon = n[i + 1] as number;
    if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lon, lat]);
  }
  return out;
}

export function inPeriods(validity: XmlNode | undefined, now: number): boolean {
  const spec = path(validity, "validityTimeSpecification");
  const start = Date.parse(textOf(path(spec, "overallStartTime")) ?? "");
  const end = Date.parse(textOf(path(spec, "overallEndTime")) ?? "");
  if (Number.isFinite(start) && now < start) return false;
  if (Number.isFinite(end) && now >= end) return false;
  const periods = childrenNamed(spec, "validPeriod");
  if (!periods.length) return true;
  return periods.some((p) => {
    const a = Date.parse(textOf(child(p, "startOfPeriod")) ?? "");
    const b = Date.parse(textOf(child(p, "endOfPeriod")) ?? "");
    return (!Number.isFinite(a) || a <= now) && (!Number.isFinite(b) || now < b);
  });
}

/** English fallback titles; the app shows the translated measure (`measure`). */
export const TITLES: Record<string, string> = {
  carriagewayClosures: "Carriageway closed",
  roadClosed: "Road closed",
  laneClosures: "Lanes closed",
};

/** Speed for closures we avoid but don't treat as impassable (see `trustOf`). */
export const PENALTY_SPEED_KPH = 5;

/**
 * … for those that are probably real: the slowest speed the traffic archive holds short of
 * closed (it stores 2 km/h steps).
 */
export const STRONG_PENALTY_SPEED_KPH = 2;

const DAY_MS = 86_400_000;

export type ClosureTrust = "hard" | "soft";

/**
 * How far a blocking record is trusted for routing.
 *
 * Spot checks of the live feed (2026-11-20) found municipal records such as a town square
 * ("publicEvent" until 2040) or a secondary through-road ("publicEvent" until 2029): almost
 * certainly recurring markets/events entered as one permanent record. Hard-blocking those
 * would make roads unroutable for years. So:
 *   - Rijkswaterstaat (national road authority, incl. its open-ended incident closures): hard
 *   - other publishers: hard only if the overall period is shorter than a year, and for
 *     "publicEvent" shorter than a week; otherwise soft (penalty, still routable)
 *   - `longIsReal`: a feed whose long closures are real works (the German road authorities':
 *     docs/research/2026-12-long-closures.md, 15 of 15 checked were): hard however long,
 *     except a "publicEvent" of a week or more
 */
export function trustOf(
  recordId: string,
  sourceName: string | undefined,
  cause: string | undefined,
  start: number,
  end: number,
  longIsReal = false,
): ClosureTrust {
  const national = /^(NL)?RWS/.test(recordId) || /\bRWS\b/.test(sourceName ?? "");
  if (national) return "hard";
  const durationMs =
    Number.isFinite(end) && Number.isFinite(start) ? end - start : Number.POSITIVE_INFINITY;
  if (!longIsReal && durationMs >= 365 * DAY_MS) return "soft";
  if (cause === "publicEvent" && durationMs >= 7 * DAY_MS) return "soft";
  return "hard";
}

/** Parses one `situationRecord`. Pure, unit-tested. */
export function parseClosureRecord(record: XmlNode, now: number): NdwClosure | undefined {
  if (!record.attrs.type?.endsWith("RoadOrCarriagewayOrLaneManagement")) return undefined;
  const recordId = record.attrs.id;
  if (!recordId) return undefined;
  const type = textOf(child(record, "roadOrCarriagewayOrLaneManagementType")) ?? "";
  if (!(type in TITLES)) return undefined;

  const lines = descendants(child(record, "locationReference"), "posList")
    .map((n) => parsePosList(n.text))
    .filter((l) => l.length >= 2);
  const first = lines[0];
  if (!first) return undefined;

  const carriageways = descendants(child(record, "locationReference"), "carriageway")
    .map((n) => textOf(n))
    .filter((v): v is string => !!v && v !== "");
  const rampOnly = carriageways.length > 0 && carriageways.every((c) => RAMPS.has(c));

  const validity = child(record, "validity");
  const spec = path(validity, "validityTimeSpecification");
  // "suspended" = the measure exists but is currently not in force
  const suspended = textOf(child(validity, "validityStatus")) === "suspended";
  const active = !suspended && inPeriods(validity, now);
  // Only mandatory measures close roads; advisory ones are shown but never block.
  // complianceOption is required by the schema — a record without it is not trusted either.
  const mandatory = textOf(child(record, "complianceOption")) === "mandatory";
  const sourceName = textOf(path(record, "source", "sourceName", "values", "value"));
  const cause = textOf(path(record, "cause", "causeType"));
  const startsAt = textOf(path(spec, "overallStartTime"));
  const endsAt = textOf(path(spec, "overallEndTime"));

  const closesRoad = active && mandatory && BLOCKING_TYPES.has(type);
  const trust = trustOf(
    recordId,
    sourceName,
    cause,
    Date.parse(startsAt ?? ""),
    Date.parse(endsAt ?? ""),
  );

  const event: TrafficEvent = {
    id: `ndw-closures:${recordId}`,
    source: "ndw-closures",
    kind: BLOCKING_TYPES.has(type) ? "closure" : "roadworks",
    title: `${TITLES[type]}${rampOnly ? " (ramp)" : ""}${sourceName ? ` – ${sourceName}` : ""}`,
    description: sourceName ? [sourceName] : [],
    measure: type,
    active,
    blocking: closesRoad && trust === "hard",
    geometry: { type: "LineString", coordinates: first },
    updatedAt: reportTime(textOf(child(record, "situationRecordVersionTime")), now),
  };
  if (closesRoad && trust === "soft") event.penalized = true;
  if (mandatory && BLOCKING_TYPES.has(type) && trust === "hard") event.routable = true;
  if (cause) event.cause = cause;
  if (rampOnly) event.rampOnly = true;
  if (!mandatory) event.advisory = true;
  if (startsAt) event.startsAt = startsAt;
  if (endsAt) event.endsAt = endsAt;
  return { event, lines, rampOnly };
}

/** What the matcher needs to provide (lets tests use a fake). */
export interface ClosureMatcher {
  match(req: MatchRequest): Promise<MatchResult | undefined>;
}

export interface ClosureEdges {
  /** Edge id → speed (0 = closed). */
  edges: Map<number, EdgeSpeed>;
  /** At least one edge was applied (after the ramp filter). */
  applied: boolean;
  errors: number;
}

const isRamp = (e: MatchedEdge) => e.use === "ramp" || e.use === "turn_channel";

/**
 * Matches a closure's lines and returns the edges to close.
 *
 * Map matching returns directed edges along the line's direction only. Most municipal
 * closures are on two-way streets, so the reversed line is matched too, and its edges are
 * closed when they lie on the same OSM ways (= same physical road, driven the other way).
 * On dual carriageways the reversed trace snaps to the other carriageway's ways (or fails the
 * plausibility check) and is ignored, so the opposite direction stays open.
 *
 * `oneWay`: the feed gives each closed direction as its own line in driving direction
 * (BW's DATEX II), so only the line's own direction is closed.
 */
export async function closureEdges(
  closure: NdwClosure,
  matcher: ClosureMatcher,
  opts: { oneWay?: boolean } = {},
): Promise<ClosureEdges> {
  const result: ClosureEdges = { edges: new Map(), applied: false, errors: 0 };
  const speed: EdgeSpeed = closure.event.blocking
    ? { speedKph: 0, closed: true, origin: closure.event.id }
    : { speedKph: closure.penaltyKph ?? PENALTY_SPEED_KPH, origin: closure.event.id };
  const keep = (e: MatchedEdge) => !closure.rampOnly || isRamp(e);

  for (const line of closure.lines) {
    const coords = thinLine(line, 15);
    const expectedLengthM = lineLengthM(coords);
    let forward: MatchResult | undefined;
    try {
      forward = await matcher.match({ coords, expectedLengthM });
    } catch {
      result.errors++;
      continue;
    }
    if (!forward) continue;
    const forwardWays = new Set(forward.edges.map((e) => e.wayId));
    for (const edge of forward.edges) {
      if (!keep(edge)) continue;
      result.edges.set(edge.id, speed);
      result.applied = true;
    }
    if (opts.oneWay) continue;

    let reverse: MatchResult | undefined;
    try {
      reverse = await matcher.match({ coords: [...coords].reverse(), expectedLengthM });
    } catch {
      result.errors++;
      continue;
    }
    if (!reverse?.edges.length) continue;
    // same physical road ⇔ every reversed edge lies on one of the forward ways
    if (!reverse.edges.every((e) => forwardWays.has(e.wayId))) continue;
    for (const edge of reverse.edges) {
      if (!keep(edge)) continue;
      result.edges.set(edge.id, speed);
      result.applied = true;
    }
  }
  return result;
}

export function createNdwClosuresSource(): TrafficSource {
  return {
    info: {
      id: "ndw-closures",
      name: "NDW – tijdelijke afsluitingen (closures)",
      country: "NL",
      publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
      license: "NDW open data terms (free reuse, attribution)",
      attribution: "© NDW",
      homepage: "https://opendata.ndw.nu",
      provides: ["events", "closures"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const closures: NdwClosure[] = [];
      const stream = await fetchStream(URL, { userAgent: ctx.userAgent });
      await streamRecords(stream, "situationRecord", (record) => {
        const c = parseClosureRecord(record, now);
        if (c) closures.push(c);
      });

      const snapshot = emptySnapshot();
      snapshot.events = closures.map((c) => c.event);
      snapshot.itemCount = closures.length;
      let matchErrors = 0;

      await mapConcurrent(
        closures.filter((c) => c.event.blocking || c.event.penalized),
        4,
        async (closure) => {
          const { edges, applied, errors } = await closureEdges(closure, ctx.matcher);
          matchErrors += errors;
          for (const [id, speed] of edges) {
            // a hard closure from another record on the same edge wins over a penalty
            if (snapshot.edgeSpeeds.get(id)?.closed) continue;
            snapshot.edgeSpeeds.set(id, speed);
          }
          if (applied) snapshot.matchedCount++;
          else snapshot.unmatched.push(closure.event.id);
        },
      );
      if (matchErrors) ctx.log(`ndw-closures: ${matchErrors} map-matching requests failed`);
      return snapshot;
    },
  };
}
