import type { Position, TrafficEvent } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { lineLengthM } from "../polyline.ts";
import {
  closesNow,
  closureEdges,
  type NdwClosure,
  STRONG_PENALTY_SPEED_KPH,
  trustOf,
} from "./ndw-closures.ts";
import {
  emptySnapshot,
  mapConcurrent,
  reportTime,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * GIPOD (Generiek Informatieplatform Openbaar Domein, Digitaal Vlaanderen) — planned
 * closures on Flemish municipal and regional roads: roadworks, markets, events. Public
 * WFS, Modellicentie Gratis Hergebruik v1.0 (free reuse with attribution).
 * https://geo.api.vlaanderen.be/GIPOD/wfs — layer HINDERGEVOLG ("consequence of a hindrance").
 *
 * Quirks:
 * - The WFS returns at most 10 000 features, so the request filters on the server: only
 *   consequences in force now that close the road to motor traffic.
 * - Zones are polygons around the street, not lines. A centre line is derived from each
 *   (`centreLine`) and map-matched like NDW's closures; the matcher's length check rejects
 *   zones that aren't street-shaped (squares, crossroads).
 * - "Closed in one direction" doesn't say which one, so those are shown but not routed.
 */

const WFS = "https://geo.api.vlaanderen.be/GIPOD/wfs";

/** Consequences (ConsequenceTreeLevel1) that close the road to motor traffic. */
const FULL = "Geen doorgang voor gemotoriseerd verkeer";
const ONE_WAY = "Afgesloten in 1 rijrichting";

interface GipodProperties {
  ZoneId?: string;
  ZoneType?: string;
  ConsequenceTreeLevel1?: string;
  HindranceGipodId?: number;
  HindranceOwner?: string;
  HindranceDescription?: string | null;
  HindranceStart?: string;
  HindranceEnd?: string;
  HindranceLastModifiedOn?: string;
}

interface GipodFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: GipodProperties;
}

/** Zones wider than this on average are areas (a square, a junction), not a street. */
const MAX_MEAN_WIDTH_M = 40;
/** Shorter zones are too short to match reliably. */
const MIN_LENGTH_M = 30;

function ringArea(ring: Position[]): number {
  // planar area in m² (equirectangular), good enough for a width estimate
  const lat0 = ((ring[0]?.[1] ?? 0) * Math.PI) / 180;
  const kx = 111_320 * Math.cos(lat0);
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const p = ring[i] as Position;
    const q = ring[i + 1] as Position;
    a += p[0] * kx * (q[1] * 110_540) - q[0] * kx * (p[1] * 110_540);
  }
  return Math.abs(a) / 2;
}

/** `n` points at equal distances along a line (first and last included). */
function resample(line: Position[], n: number): Position[] {
  const total = lineLengthM(line);
  const out: Position[] = [];
  let seg = 0;
  let done = 0;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (seg < line.length - 2) {
      const len = distanceM(line[seg] as Position, line[seg + 1] as Position);
      if (done + len >= target) break;
      done += len;
      seg++;
    }
    const a = line[seg] as Position;
    const b = line[seg + 1] ?? a;
    const len = distanceM(a, b);
    const f = len > 0 ? Math.min(1, Math.max(0, (target - done) / len)) : 0;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

/**
 * The centre line of a street-shaped polygon: split the ring at its two farthest-apart
 * points (the ends of the street) and average the two sides. Undefined for polygons that
 * are too small or too wide to be a stretch of street. Pure, unit-tested.
 */
export function centreLine(ring: Position[]): Position[] | undefined {
  const pts = ring.slice(0, -1); // drop the closing point
  if (pts.length < 4) return undefined;
  // farthest pair: exact for small rings, sampled for large ones
  const step = Math.max(1, Math.floor(pts.length / 60));
  let best = 0;
  let ia = 0;
  let ib = 0;
  for (let i = 0; i < pts.length; i += step)
    for (let j = 0; j < pts.length; j++) {
      const d = distanceM(pts[i] as Position, pts[j] as Position);
      if (d > best) {
        best = d;
        ia = i;
        ib = j;
      }
    }
  if (best < MIN_LENGTH_M) return undefined;
  if (ringArea(ring) / best > MAX_MEAN_WIDTH_M) return undefined;
  const [i, j] = ia < ib ? [ia, ib] : [ib, ia];
  const sideA = pts.slice(i, j + 1);
  const sideB = [...pts.slice(j), ...pts.slice(0, i + 1)].reverse();
  if (sideA.length < 2 || sideB.length < 2) return undefined;
  const n = Math.min(60, Math.max(3, Math.round(best / 15) + 1));
  const a = resample(sideA, n);
  const b = resample(sideB, n);
  const line = a.map((p, k) => {
    const q = b[k] as Position;
    return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as Position;
  });
  // ends at the true street ends, not halfway into the zone's rounded caps
  line[0] = pts[i] as Position;
  line[line.length - 1] = pts[j] as Position;
  return line;
}

function outerRings(geometry: GipodFeature["geometry"]): Position[][] {
  if (geometry?.type === "Polygon")
    return [((geometry.coordinates as Position[][]) ?? [])[0] ?? []];
  if (geometry?.type === "MultiPolygon")
    return ((geometry.coordinates as Position[][][]) ?? []).map((p) => p[0] ?? []);
  return [];
}

/** One zone of the WFS answer → a closure (event + lines to match). Pure, unit-tested. */
export function parseGipodFeature(f: GipodFeature, now: number): NdwClosure | undefined {
  const p = f.properties;
  if (!p?.ZoneId || !p.ConsequenceTreeLevel1) return undefined;
  const consequence = p.ConsequenceTreeLevel1;
  const full = consequence.startsWith(FULL);
  const oneWay = consequence.startsWith(ONE_WAY);
  if (!full && !oneWay) return undefined;
  const start = Date.parse(p.HindranceStart ?? "");
  const end = Date.parse(p.HindranceEnd ?? "");
  const active = (!Number.isFinite(start) || start <= now) && (!Number.isFinite(end) || now < end);

  const rings = outerRings(f.geometry).filter((r) => r.length >= 4);
  const lines = rings.map(centreLine).filter((l): l is Position[] => !!l);
  const first = lines[0];
  const firstRing = rings[0];
  if (!firstRing) return undefined;
  // a zone we can't turn into a line is still shown, as a point at its middle
  const centre = firstRing.reduce<Position>(
    (acc, q) => [acc[0] + q[0] / firstRing.length, acc[1] + q[1] / firstRing.length],
    [0, 0],
  );

  // "except local traffic": reachable for people who live or deliver there, so only avoided
  const localAccess = full && consequence.includes("plaatselijk verkeer");
  const trust = trustOf(`gipod:${p.ZoneId}`, p.HindranceOwner, undefined, start, end);
  const closes = active && full && !!first;

  const description = [p.HindranceOwner, p.HindranceDescription ?? undefined]
    .map((s) => s?.trim().slice(0, 500))
    .filter((s): s is string => !!s);
  const event: TrafficEvent = {
    id: `gipod:${p.ZoneId}`,
    source: "gipod",
    kind: "closure",
    title: `${full ? "Afgesloten" : "Afgesloten in 1 rijrichting"}${p.HindranceOwner ? ` – ${p.HindranceOwner}` : ""}`,
    description,
    measure: full ? "roadClosed" : "carriagewayClosures",
    active,
    blocking: closes && trust === "hard" && !localAccess,
    geometry: first
      ? { type: "LineString", coordinates: first }
      : { type: "Point", coordinates: centre },
    updatedAt: reportTime(p.HindranceLastModifiedOn, now),
  };
  if (closes && (trust === "soft" || localAccess)) event.penalized = true;
  if (full && first && trust === "hard" && !localAccess) event.routable = true;
  if (p.ZoneType === "WerfZone") event.cause = "roadworks";
  if (p.HindranceStart) event.startsAt = p.HindranceStart;
  if (p.HindranceEnd) event.endsAt = p.HindranceEnd;
  const closure: NdwClosure = { event, lines, rampOnly: false };
  if (event.penalized && !localAccess && probablyReal(p, lines, now))
    closure.penaltyKph = STRONG_PENALTY_SPEED_KPH;
  return closure;
}

/** Phased works, working hours, or "shorter than the period asked for": a permit's window. */
const PERMIT_WINDOW = /\b(fase|fases|werkuren|korter)\b/i;
const HALF_YEAR_MS = 182 * 86_400_000;

/**
 * A zone of a year or more that is probably closed for real (docs/research/2026-12-long-
 * closures.md): short (1 km at most), changed within half a year, its text no permit's window.
 * Those get the strongest penalty, the rest the usual one (GIPOD's long periods are often
 * permits for phased works along a long zone).
 */
function probablyReal(p: GipodProperties, lines: Position[][], now: number): boolean {
  const lengthM = lines.reduce((sum, l) => sum + lineLengthM(l), 0);
  const changed = Date.parse(p.HindranceLastModifiedOn ?? "");
  return (
    lengthM <= 1_000 &&
    Number.isFinite(changed) &&
    now - changed <= HALF_YEAR_MS &&
    !PERMIT_WINDOW.test(p.HindranceDescription ?? "")
  );
}

/** Server-side filter: closures to motor traffic that are in force at `now`. */
export function gipodQuery(now: number): string {
  const at = new Date(now).toISOString().replace(/\.\d+Z$/, "Z");
  const like = (v: string) =>
    `<fes:PropertyIsLike wildCard="*" singleChar="." escapeChar="!"><fes:ValueReference>ConsequenceTreeLevel1</fes:ValueReference><fes:Literal>${v}*</fes:Literal></fes:PropertyIsLike>`;
  const filter =
    `<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0"><fes:And><fes:Or>${like(FULL)}${like(ONE_WAY)}</fes:Or>` +
    `<fes:PropertyIsLessThanOrEqualTo><fes:ValueReference>HindranceStart</fes:ValueReference><fes:Literal>${at}</fes:Literal></fes:PropertyIsLessThanOrEqualTo>` +
    `<fes:PropertyIsGreaterThan><fes:ValueReference>HindranceEnd</fes:ValueReference><fes:Literal>${at}</fes:Literal></fes:PropertyIsGreaterThan>` +
    `</fes:And></fes:Filter>`;
  const params = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: "GIPOD:HINDERGEVOLG",
    outputFormat: "application/json",
    srsName: "EPSG:4326",
    filter,
  });
  return `${WFS}?${params}`;
}

export function createGipodSource(): TrafficSource {
  return {
    info: {
      id: "gipod",
      name: "GIPOD – geplande mobiliteitshinder (Flanders)",
      country: "BE",
      publisher: "Digitaal Vlaanderen (GIPOD)",
      license: "Modellicentie Gratis Hergebruik v1.0",
      attribution: "© Digitaal Vlaanderen – GIPOD",
      homepage: "https://www.vlaanderen.be/digitaal-vlaanderen/onze-oplossingen/gipod",
      provides: ["events", "closures"],
      // planned measures; they change a few times a day
      pollIntervalS: 900,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const now = ctx.now();
      const res = await fetch(gipodQuery(now), {
        headers: { "user-agent": ctx.userAgent },
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`GIPOD WFS: HTTP ${res.status}`);
      const json = (await res.json()) as { features?: GipodFeature[] };
      const closures = (json.features ?? [])
        .map((f) => parseGipodFeature(f, now))
        .filter((c): c is NdwClosure => !!c);

      const snapshot = emptySnapshot();
      snapshot.events = closures.map((c) => c.event);
      snapshot.itemCount = closures.length;
      let matchErrors = 0;
      await mapConcurrent(
        // (all of them in force: the query asks for nothing else)
        closures.filter((c) => closesNow(c.event)),
        4,
        async (closure) => {
          const result = await closureEdges(closure, ctx.matcher);
          const { edges, applied, errors } = result;
          matchErrors += errors;
          if (result.bothDirections) closure.event.bothDirections = true;
          for (const [id, speed] of edges) {
            if (snapshot.edgeSpeeds.get(id)?.closed) continue;
            snapshot.edgeSpeeds.set(id, speed);
          }
          if (applied) snapshot.matchedCount++;
          else snapshot.unmatched.push(closure.event.id);
        },
      );
      if (matchErrors) ctx.log(`gipod: ${matchErrors} map-matching requests failed`);
      return snapshot;
    },
  };
}
