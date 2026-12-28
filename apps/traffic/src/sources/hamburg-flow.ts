import { createHash } from "node:crypto";
import type { FlowLevel, FlowSegment, Position, SourceId } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import type { Matcher } from "../matcher.ts";
import { lineLengthM } from "../polyline.ts";
import { connectedParts, type MatchedEdge, type MatchResult, splitFlow } from "../valhalla.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  flowCompactor,
  forEachConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Verkehrslage Hamburg: the traffic state on every road segment the city has data for, every
 * 5 minutes. ~20,000 segments, ~6,400 km: Hamburg's streets down to residential ones, main
 * roads around it, and the motorways south to Lüneburg, Hannover and Bremen and north to
 * Itzehoe, Flensburg and Lübeck. Published by the Behörde für Verkehr und Mobilitätswende
 * (BVM) under Datenlizenz Deutschland – Namensnennung 2.0, from INRIX floating car data
 * (via TraffGo Road GmbH). WFS, no registration.
 * https://metaver.de/trefferanzeige?docuuid=22E00411-7932-47A6-B2DA-26F6E3E22B5E
 *
 * There are no speeds, only four classes of the speed index GI = current speed / free-flow
 * speed: 1 "fliessend" GI > 0.7, 2 "dicht" 0.4–0.7, 3 "zäh" 0.2–0.4, 4 "gestaut" < 0.2.
 *
 * Quirks (checked 2026-12-06):
 * - The WFS lines run in the driving direction (motorway segments only map-match forwards);
 *   the same data on api.hamburg.de runs backwards and has only 11,021 of the 20,430
 *   segments (ids collide, see next point), so the WFS is used.
 * - Feature ids are not unique (the `strassenklasse: "unbekannt"` segments reuse the ids of
 *   the others) and the set of segments changes every refresh (segments without data drop
 *   out). Segments are known by their geometry, as the match cache knows them anyway.
 * - `strassenklasse` is unreliable (motorways appear as "Hauptverkehrsstraße"): unused.
 * - No compression, ~22 MB per full download. So the full set is fetched every
 *   `FULL_EVERY_MS`, and the polls in between ask only for the segments that are not
 *   free-flowing (a WFS filter, 1.3 MB on a Sunday morning, 5.4 MB on a weekday afternoon). Between two full downloads, a segment of the last
 *   full set that is missing from the jam list counts as free-flowing again.
 */

const WFS = "https://geodienste.hamburg.de/wfs_hh_verkehrslage";
const FULL_EVERY_MS = 30 * 60_000;
/** Max new (uncached) map-matching requests per poll (NDW: same), the rest next poll. */
const MATCH_BUDGET_PER_POLL = 4000;
/**
 * A jam list this much shorter than the last full set's jams is taken for a service hiccup:
 * the poll fails and the last snapshot stays (an empty list would clear every jam for 5
 * minutes). Below this many jams in the full set, an empty list is plausible (night).
 */
const MIN_JAMS_FOR_EMPTY_CHECK = 100;
/**
 * Slow segments older than this are ignored: a feed that keeps answering but stops updating
 * must not keep a jam in routing (the state only drops a source after failed polls).
 */
const MAX_JAM_AGE_MS = 20 * 60_000;
/** "dicht" slows only roads at least this fast (see `hamburgEdgeSpeed`). */
const DENSE_MIN_KPH = 70;

export type HamburgClass = "fliessend" | "dicht" | "zäh" | "stockend" | "gestaut";

/**
 * Per class: the level drawn on the map, and the share of the free-flow speed assumed for
 * routing (the middle of the class's GI range; class 4 has no lower bound).
 */
export const HAMBURG_CLASSES: Record<HamburgClass, { level: FlowLevel; ratio: number }> = {
  fliessend: { level: "free", ratio: 1 },
  dicht: { level: "moderate", ratio: 0.55 },
  zäh: { level: "slow", ratio: 0.3 },
  // not one of Hamburg's: the worst class of a city whose jams last for hours (Barcelona)
  stockend: { level: "jam", ratio: 0.2 },
  gestaut: { level: "jam", ratio: 0.1 },
};

export interface HamburgSegment {
  /** The segment's geometry as a key (the feed's ids are neither unique nor stable). */
  key: string;
  /** Short id derived from the key (flow segment and unmatched ids). */
  id: string;
  line: Position[];
  state: HamburgClass;
  /** Measured speed (other cities' feeds); without it the middle of the class's range counts. */
  speedKph?: number;
  /** ISO time (UTC) of the state. */
  measuredAt: string;
}

/** Class name of the feed → our class; undefined for anything else. */
export function hamburgClass(value: unknown): HamburgClass | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "fliessend" || v === "fließend") return "fliessend";
  if (v === "dicht") return "dicht";
  if (v === "zäh" || v === "zaeh") return "zäh";
  // class 4, "gestauter Verkehr" in the documentation, comes as "gestaut"
  if (v.startsWith("gestaut") || v === "stau") return "gestaut";
  return undefined;
}

/** WFS GetFeature as GeoJSON in WGS84; `jamsOnly`: only the segments that aren't free-flowing. */
export function verkehrslageUrl(jamsOnly: boolean): string {
  const query = new URLSearchParams({
    SERVICE: "WFS",
    VERSION: "2.0.0",
    REQUEST: "GetFeature",
    typeNames: "de.hh.up:verkehrslage",
    outputFormat: "application/geo+json",
    srsName: "EPSG:4326",
  });
  if (jamsOnly)
    query.set(
      "FILTER",
      '<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0"><fes:PropertyIsNotEqualTo>' +
        "<fes:ValueReference>zustandsklasse</fes:ValueReference><fes:Literal>fliessend</fes:Literal>" +
        "</fes:PropertyIsNotEqualTo></fes:Filter>",
    );
  return `${WFS}?${query}`;
}

const inRegion = ([lon, lat]: Position) => lon > 5 && lon < 16 && lat > 47 && lat < 56;

/** The line's key: its points to ~1 m. */
export function segmentKey(line: Position[]): string {
  return line.map(([lon, lat]) => `${lon.toFixed(5)},${lat.toFixed(5)}`).join(";");
}

/** `zeitstempel_utc` ("2026-12-06T08:55:00", UTC without a zone) → ISO; undefined if invalid. */
function utcTime(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/**
 * The segments of one WFS answer. Skips features without a known class, a line of two or
 * more points in the region, or a time; `skipped` counts them.
 */
export function parseVerkehrslage(json: unknown): { segments: HamburgSegment[]; skipped: number } {
  const features = (json as { features?: unknown[] } | null)?.features;
  const segments: HamburgSegment[] = [];
  let skipped = 0;
  if (!Array.isArray(features)) return { segments, skipped };
  const seen = new Set<string>();
  for (const f of features) {
    const feature = f as {
      geometry?: { type?: string; coordinates?: unknown };
      properties?: Record<string, unknown>;
    };
    const state = hamburgClass(feature.properties?.zustandsklasse);
    const measuredAt = utcTime(feature.properties?.zeitstempel_utc);
    const coords = feature.geometry?.type === "LineString" ? feature.geometry.coordinates : null;
    const line = Array.isArray(coords)
      ? coords.filter(
          (p): p is Position =>
            Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number",
        )
      : [];
    if (!state || !measuredAt || line.length < 2 || !line.every(inRegion)) {
      skipped++;
      continue;
    }
    const key = segmentKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    const id = `hamburg-flow:${createHash("sha1").update(key).digest("hex").slice(0, 12)}`;
    segments.push({ key, id, line: line.map(([lon, lat]) => [lon, lat]), state, measuredAt });
  }
  return { segments, skipped };
}

/**
 * The current state of every segment from the last full download and a newer jam list (the
 * segments that aren't free-flowing now): a segment of the full set missing from the jam list
 * is free-flowing again (with the full set's time: when it was last seen with data); jam-list
 * segments the full set doesn't have are added. Without a jam list, the full set as it is.
 */
export function currentSegments(
  full: readonly HamburgSegment[],
  jams?: readonly HamburgSegment[],
): HamburgSegment[] {
  if (!jams) return [...full];
  const jammed = new Map(jams.map((s) => [s.key, s]));
  const out: HamburgSegment[] = [];
  for (const s of full) {
    const jam = jammed.get(s.key);
    if (jam) {
      out.push(jam);
      jammed.delete(s.key);
    } else out.push(s.state === "fliessend" ? s : { ...s, state: "fliessend" });
  }
  out.push(...jammed.values());
  return out;
}

/**
 * The speed to write for one matched edge, or undefined to leave Valhalla's own. The GI is
 * relative to the free-flow speed, which is closer to the speed limit than to Valhalla's
 * speed (that one already includes junction delays in towns): the estimate is the class's
 * share of the limit, written only when clearly below Valhalla's speed. "dicht" (GI 0.4–0.7)
 * only counts on fast roads (reference ≥ `DENSE_MIN_KPH`): there it is a real slow-down
 * (motorway: 55% of 120 = 66 km/h), in towns it is ordinary daytime traffic that Valhalla's
 * speeds already include (most town streets have no limit in OSM, so the reference would be
 * Valhalla's own speed and every "dicht" street would get slower than usual).
 */
export function hamburgEdgeSpeed(
  state: HamburgClass,
  edge: MatchedEdge,
  origin: string,
  measuredKph?: number,
): EdgeSpeed | undefined {
  const { ratio } = HAMBURG_CLASSES[state];
  if (ratio >= 1 || edge.speedKph <= 0) return undefined;
  const reference = edge.speedLimitKph ?? edge.speedKph;
  if (state === "dicht" && reference < DENSE_MIN_KPH) return undefined;
  const estimate = measuredKph ?? ratio * reference;
  if (estimate >= edge.speedKph * 0.85) return undefined;
  return { speedKph: Math.max(3, estimate), freeFlowKph: edge.speedKph, origin };
}

type MatchLike = Pick<Matcher, "cached" | "match">;

/** What one segment says about one edge: `speed` when it is slow there. */
export interface EdgeReading {
  edge: MatchedEdge;
  /** The segment runs on beyond both ends of the edge, so it covers all of it. */
  whole: boolean;
  /** A point of the covered part. */
  at: Position;
  speed?: EdgeSpeed;
}

const matchOptions = { searchRadiusM: 25, breakageDistanceM: 3000 };

/**
 * Matches the segments (spending `budget` only on uncached ones) into a snapshot. Where
 * segments overlap, the slowest speed wins; with `readings`, they are collected there instead of
 * writing speeds.
 */
export async function hamburgSnapshot(
  all: readonly HamburgSegment[],
  matcher: MatchLike,
  now: number,
  budget = { remaining: MATCH_BUDGET_PER_POLL },
  source: SourceId = "hamburg-flow",
  readings?: EdgeReading[],
): Promise<SourceSnapshot & { matchErrors: number; pending: number }> {
  const snapshot = { ...emptySnapshot(), matchErrors: 0, pending: 0 };
  const compactFlow = flowCompactor();
  const segments = all.filter(
    (s) => s.state === "fliessend" || now - Date.parse(s.measuredAt) <= MAX_JAM_AGE_MS,
  );
  snapshot.itemCount = segments.length;
  // jams first: after a start or a graph rebuild the match budget reaches them in the first poll
  const ordered = [
    ...segments.filter((s) => s.state !== "fliessend"),
    ...segments.filter((s) => s.state === "fliessend"),
  ];
  await forEachConcurrent(ordered, 8, async (s) => {
    const req = { coords: s.line, options: matchOptions, expectedLengthM: lineLengthM(s.line) };
    let match: MatchResult | undefined | null = matcher.cached(req);
    if (match === null) {
      if (budget.remaining <= 0) {
        snapshot.pending++;
        return;
      }
      budget.remaining--;
      try {
        match = await matcher.match(req);
      } catch {
        snapshot.matchErrors++;
        return;
      }
    }
    if (!match || match.shape.length < 2) {
      // only segments that would slow the router count as unmatched (as for the other sources)
      if (s.state !== "fliessend") snapshot.unmatched.push(s.id);
      return;
    }
    snapshot.matchedCount++;
    const { level, ratio } = HAMBURG_CLASSES[s.state];
    const first = match.edges[0];
    const freeFlowKph = first ? (first.speedLimitKph ?? first.speedKph) : undefined;
    const id = s.id;
    const segment: FlowSegment = {
      id,
      source,
      // without a measured speed: the middle of the class's range (an estimate, see HAMBURG_CLASSES)
      speedKph: Math.round(s.speedKph ?? (freeFlowKph ?? 50) * ratio),
      level,
      measuredAt: s.measuredAt,
      geometry: { type: "LineString", coordinates: match.shape },
    };
    if (freeFlowKph) segment.freeFlowKph = freeFlowKph;
    if (first?.roadClass) segment.roadClass = first.roadClass;
    for (const part of splitFlow(segment, connectedParts(match)))
      snapshot.flow.push(compactFlow(part));
    for (const [i, edge] of match.edges.entries()) {
      const speed = hamburgEdgeSpeed(s.state, edge, id, s.speedKph);
      if (readings) {
        const at = match.shape[(edge.beginShapeIndex + edge.endShapeIndex) >> 1];
        const whole = i > 0 && i < match.edges.length - 1;
        if (at) readings.push({ edge, whole, at, ...(speed ? { speed } : {}) });
        continue;
      }
      const known = snapshot.edgeSpeeds.get(edge.id);
      if (speed && !(known && known.speedKph <= speed.speedKph))
        snapshot.edgeSpeeds.set(edge.id, speed);
    }
  });
  return snapshot;
}

async function fetchJson(url: string, ctx: SourceContext): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "user-agent": ctx.userAgent, accept: "application/geo+json" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Verkehrslage Hamburg ${res.status}`);
  return res.json();
}

export function createHamburgFlowSource(): TrafficSource {
  let full: { at: number; segments: HamburgSegment[] } | undefined;
  return {
    info: {
      id: "hamburg-flow",
      name: "Verkehrslage Hamburg",
      country: "DE",
      publisher: "Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende",
      // We estimate km/h from traffic levels. Both apps show the licence but omit attribution.
      license: "Datenlizenz Deutschland – Namensnennung 2.0 [Daten bearbeitet]",
      attribution: "© Freie und Hansestadt Hamburg, BVM (dl-de/by-2-0) [Daten bearbeitet]",
      homepage: "https://api.hamburg.de/datasets/v1/verkehrslage",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      let jams: HamburgSegment[] | undefined;
      let downloaded = false;
      if (!full || ctx.now() - full.at >= FULL_EVERY_MS) {
        try {
          const { segments, skipped } = parseVerkehrslage(
            await fetchJson(verkehrslageUrl(false), ctx),
          );
          // an empty answer (service hiccup) must not wipe the network until the next full one
          if (!segments.length) throw new Error(`no segments (${skipped} skipped)`);
          full = { at: ctx.now(), segments };
          downloaded = true;
          if (skipped) ctx.log(`hamburg-flow: ${skipped} features skipped`);
        } catch (err) {
          // without any full set there is nothing to show; with one, the jam list still works
          // and the 22 MB download is tried again in FULL_EVERY_MS, not every poll
          if (!full) throw new Error(`Verkehrslage Hamburg: ${describeError(err)}`);
          ctx.log(
            `hamburg-flow: full download failed, keeping the last one: ${describeError(err)}`,
          );
          full.at = ctx.now();
        }
      }
      if (!downloaded) {
        jams = parseVerkehrslage(await fetchJson(verkehrslageUrl(true), ctx)).segments;
        const before = full.segments.filter((s) => s.state !== "fliessend").length;
        if (!jams.length && before >= MIN_JAMS_FOR_EMPTY_CHECK)
          throw new Error(`Verkehrslage Hamburg: empty jam list, the last full set had ${before}`);
      }
      const segments = currentSegments(full.segments, jams);
      const snapshot = await hamburgSnapshot(segments, ctx.matcher, ctx.now());
      if (snapshot.matchErrors)
        ctx.log(`hamburg-flow: ${snapshot.matchErrors} map-matching requests failed`);
      if (snapshot.pending)
        ctx.log(`hamburg-flow: match budget used up, ${snapshot.pending} segments next poll`);
      const { matchErrors: _e, pending: _p, ...result } = snapshot;
      return result;
    },
  };
}
