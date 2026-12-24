import type { Position, TrafficEvent } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { LineIndex } from "../along.ts";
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
  /**
   * The first line (the event's geometry) was matched against its direction too. Not on a
   * motorway: one roadway for both directions is a reversible lane there (the A1 near Muiden),
   * and the apps, which look 40 m around the route, would report it on the open carriageways
   * beside it.
   */
  bothDirections: boolean;
  errors: number;
}

/** Whether the router applies the closure now. */
export const closesNow = (e: TrafficEvent) => e.blocking || e.penalized === true;

/**
 * Whether to match a closure: one in force, for the router, and one that is only planned, to
 * learn whether it will close both directions (`TrafficEvent.bothDirections`).
 */
export const needsMatch = (e: TrafficEvent) => closesNow(e) || e.routable === true;

/** Whether a site's lines, each in its driving direction, cover both: one runs against the first. */
export function coverBothDirections([first, ...others]: readonly Position[][]): boolean {
  if (!first) return false;
  const a = first[0] as Position;
  const b = first.at(-1) as Position;
  const squared = (p: Position, q: Position) => distanceM(p, q) ** 2;
  return others.some((line) => {
    const c = line[0] as Position;
    const d = line.at(-1) as Position;
    // squared, this is the sign of the dot product of a→b and c→d, wherever the lines lie
    return squared(a, d) + squared(b, c) < squared(a, c) + squared(b, d);
  });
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
 *
 * `maxSnapM`: for feeds whose lines lie on the road itself but say nothing about the driving
 * direction (both carriageways drawn the same way). In each direction of the line the edges this
 * close to it count, whatever the other direction gave: a line drawn against the traffic of its
 * carriageway only matches reversed, forwards it lands on the opposite one.
 */
export async function closureEdges(
  closure: NdwClosure,
  matcher: ClosureMatcher,
  opts: ClosureMatchOptions = {},
): Promise<ClosureEdges> {
  const result: ClosureEdges = {
    edges: new Map(),
    applied: false,
    bothDirections: false,
    errors: 0,
  };
  const speed: EdgeSpeed = closure.event.blocking
    ? { speedKph: 0, closed: true, origin: closure.event.id }
    : { speedKph: closure.penaltyKph ?? PENALTY_SPEED_KPH, origin: closure.event.id };
  const keep = (e: MatchedEdge) => !closure.rampOnly || isRamp(e);
  const { maxSnapM } = opts;
  /** Returns whether any of them was closed. */
  const close = (edges: readonly MatchedEdge[]): boolean => {
    const kept = edges.filter(keep);
    for (const edge of kept) result.edges.set(edge.id, speed);
    if (kept.length) result.applied = true;
    return kept.length > 0;
  };

  for (const [i, line] of closure.lines.entries()) {
    const closeBack = (edges: readonly MatchedEdge[]) => {
      if (close(edges) && i === 0 && !edges.some((e) => e.roadClass === "motorway"))
        result.bothDirections = true;
    };
    const coords = thinLine(line, 15);
    const expectedLengthM = lineLengthM(coords);
    const request = (c: Position[]): MatchRequest => ({
      coords: c,
      expectedLengthM,
    });
    const road = maxSnapM === undefined ? undefined : new LineIndex(line, maxSnapM);
    let forward: MatchResult | undefined;
    try {
      forward = await matcher.match(request(coords));
    } catch {
      result.errors++;
      continue;
    }
    if (!forward && !road) continue;
    if (forward) close(road ? edgesOnLine(forward, road) : forward.edges);
    if (opts.oneWay) continue;

    let reverse: MatchResult | undefined;
    try {
      reverse = await matcher.match(request([...coords].reverse()));
    } catch {
      result.errors++;
      continue;
    }
    if (!reverse?.edges.length) continue;
    if (road) {
      closeBack(edgesOnLine(reverse, road));
      continue;
    }
    // same physical road ⇔ every reversed edge lies on one of the forward ways
    const forwardWays = new Set(forward?.edges.map((e) => e.wayId));
    if (reverse.edges.every((e) => forwardWays.has(e.wayId))) closeBack(reverse.edges);
  }
  return result;
}

export interface ClosureMatchOptions {
  oneWay?: boolean;
  maxSnapM?: number;
}

/**
 * An end of the match that runs over the junction by less than this (and less than a fifth of the
 * match) is not part of the closure. Without the check, a side road's closure drawn up to the
 * middle of the main road would close the main road to its next junction, kilometres away in the
 * country.
 */
const STUB_M = 30;

/** `edges` without the stub at its start (see `STUB_M`). */
function withoutStub(edges: readonly MatchedEdge[], stubM: number): readonly MatchedEdge[] {
  let cut = 0;
  let i = 0;
  while (i < edges.length - 1) {
    cut += (edges[i] as MatchedEdge).lengthM;
    if (cut >= stubM) break;
    i++;
  }
  return edges.slice(i);
}

/**
 * The edges of a match that lie on the line: all of an edge's points near it. Edges elsewhere (a
 * detour round a bend the map draws differently, another road) are left out, so a long closure
 * with one odd spot still closes the road.
 */
export function edgesOnLine(match: MatchResult, line: LineIndex): MatchedEdge[] {
  const stubM = Math.min(STUB_M, match.lengthM / 5);
  const edges = withoutStub(withoutStub(match.edges, stubM).toReversed(), stubM).toReversed();
  return edges.filter((e) => {
    const shape = match.shape.slice(e.beginShapeIndex, e.endShapeIndex + 1);
    return shape.length > 0 && shape.every((p) => line.near(p));
  });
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
        closures.filter((c) => needsMatch(c.event)),
        4,
        async (closure) => {
          const { event } = closure;
          const result = await closureEdges(closure, ctx.matcher);
          const { edges, applied, errors } = result;
          matchErrors += errors;
          if (result.bothDirections) event.bothDirections = true;
          if (!closesNow(event)) return;
          for (const [id, speed] of edges) {
            // a hard closure from another record on the same edge wins over a penalty
            if (snapshot.edgeSpeeds.get(id)?.closed) continue;
            snapshot.edgeSpeeds.set(id, speed);
          }
          if (applied) snapshot.matchedCount++;
          else snapshot.unmatched.push(event.id);
        },
      );
      if (matchErrors) ctx.log(`ndw-closures: ${matchErrors} map-matching requests failed`);
      return snapshot;
    },
  };
}
