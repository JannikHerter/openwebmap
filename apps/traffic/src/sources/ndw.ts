import { setImmediate } from "node:timers/promises";
import { type FlowSegment, flowLevel, type Position } from "@openwebmap/shared";
import { type FlowLine, type PackedMatch, unpackFlowLine } from "../packed-match.ts";
import { connectedParts, type MatchResult, splitFlow } from "../valhalla.ts";
import {
  childrenNamed,
  descendants,
  fetchStream,
  numberOf,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import {
  compactFlow,
  emptySnapshot,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * NDW (Nationaal Dataportaal Wegverkeer, Netherlands) open data — DATEX II 2.3.
 *
 * - measurement_current.xml.gz: site table. ~20k loop-detector sites (points with an
 *   OpenLR point-along-line reference) and ~68k travel-time itineraries (lines).
 * - trafficspeed.xml.gz: per-minute speeds from loop detectors (mostly motorways).
 * - traveltime.xml.gz: per-minute travel times incl. a free-flow reference value. These
 *   are partly based on floating-car data and also cover urban roads.
 */

const BASE = "https://opendata.ndw.nu";
const SITE_TABLE_TTL_MS = 24 * 3600_000;
/** Max new (uncached) map-matching requests per poll, so the first start doesn't flood Valhalla. */
const MATCH_BUDGET_PER_POLL = 4000;
/** Loop-detector speeds are applied to the road this far before/after the detector. */
const DETECTOR_REACH_M = 400;
/**
 * Older measurements are dropped. On 2026-12-09 every value in both feeds was 1–3 minutes old
 * (data/ndw-staleness), so this only cuts off a feed that keeps answering but stops updating:
 * the state drops a source only after failed polls, so the last jam would stay in routing.
 * Measured against our clock, not `publicationTime`, which freezes with the rest of the file.
 */
export const MAX_VALUE_AGE_MS = 15 * 60_000;

/** False for a measurement older than MAX_VALUE_AGE_MS or with an unreadable time. */
export function isFresh(measuredAt: string, now: number): boolean {
  return now - Date.parse(measuredAt) <= MAX_VALUE_AGE_MS;
}

export interface PointSite {
  kind: "point";
  id: string;
  name?: string;
  /** Road stretch the detector sits on (OpenLR LRP → last LRP) and its offset along it. */
  line: Position[];
  offsetM: number;
}

export interface ItinerarySite {
  kind: "itinerary";
  id: string;
  name?: string;
  line: Position[];
  lengthM: number;
}

export type NdwSite = PointSite | ItinerarySite;

function coordOf(node: XmlNode | undefined): Position | undefined {
  const lat = numberOf(path(node, "latitude"));
  const lon = numberOf(path(node, "longitude"));
  return lat !== undefined && lon !== undefined ? [lon, lat] : undefined;
}

/** Parses one `measurementSiteRecord` of the NDW site table. */
export function parseSiteRecord(record: XmlNode): NdwSite | undefined {
  const id = record.attrs.id;
  const location = path(record, "measurementSiteLocation");
  if (!id || !location) return undefined;
  const name = textOf(path(record, "measurementSiteName", "values", "value"));
  const type = location.attrs.type;

  if (type === "Point") {
    const along = path(
      location,
      "pointExtension",
      "openlrExtendedPoint",
      "openlrPointLocationReference",
      "openlrPointAlongLine",
    );
    const first = coordOf(path(along, "openlrLocationReferencePoint", "openlrCoordinate"));
    const last = coordOf(path(along, "openlrLastLocationReferencePoint", "openlrCoordinate"));
    if (!first || !last) return undefined;
    const site: PointSite = {
      kind: "point",
      id,
      line: [first, last],
      offsetM: numberOf(path(along, "openlrPositiveOffset")) ?? 0,
    };
    if (name) site.name = name;
    return site;
  }

  if (type === "ItineraryByIndexedLocations") {
    const line: Position[] = [];
    let lengthM = 0;
    for (const item of childrenNamed(location, "locationContainedInItinerary")) {
      const loc = path(item, "location");
      const coords = path(loc, "linearExtension", "linearByCoordinatesExtension");
      const start = coordOf(path(coords, "linearCoordinatesStartPoint", "pointCoordinates"));
      const end = coordOf(path(coords, "linearCoordinatesEndPoint", "pointCoordinates"));
      if (!start || !end) return undefined;
      const last = line[line.length - 1];
      if (!last || last[0] !== start[0] || last[1] !== start[1]) line.push(start);
      line.push(end);
      lengthM +=
        numberOf(
          path(
            loc,
            "supplementaryPositionalDescription",
            "affectedCarriagewayAndLanes",
            "lengthAffected",
          ),
        ) ?? 0;
    }
    if (line.length < 2 || lengthM <= 0) return undefined;
    const site: ItinerarySite = { kind: "itinerary", id, line, lengthM };
    if (name) site.name = name;
    return site;
  }
  return undefined;
}

export interface SpeedMeasurement {
  siteId: string;
  speedKph: number;
  measuredAt: string;
}

/** Averages the lane speeds of one `siteMeasurements` element of trafficspeed.xml. */
export function parseSpeedMeasurement(node: XmlNode): SpeedMeasurement | undefined {
  const siteId = path(node, "measurementSiteReference")?.attrs.id;
  const measuredAt = textOf(path(node, "measurementTimeDefault"));
  if (!siteId || !measuredAt) return undefined;
  let weighted = 0;
  let weight = 0;
  for (const basic of descendants(node, "basicData")) {
    if (basic.attrs.type !== "TrafficSpeed") continue;
    const avg = path(basic, "averageVehicleSpeed");
    const speed = numberOf(path(avg, "speed"));
    if (speed === undefined || speed <= 0) continue;
    const n = Number(avg?.attrs.numberOfInputValuesUsed ?? 1) || 1;
    weighted += speed * n;
    weight += n;
  }
  if (weight === 0) return undefined;
  return { siteId, speedKph: weighted / weight, measuredAt };
}

export interface TravelTimeMeasurement {
  siteId: string;
  durationS: number;
  referenceS?: number;
  quality?: number;
  measuredAt: string;
}

export function parseTravelTime(node: XmlNode): TravelTimeMeasurement | undefined {
  const siteId = path(node, "measurementSiteReference")?.attrs.id;
  const measuredAt = textOf(path(node, "measurementTimeDefault"));
  const measured = path(node, "measuredValue", "measuredValue");
  const travelTime = path(measured, "basicData", "travelTime");
  const durationS = numberOf(path(travelTime, "duration"));
  if (!siteId || !measuredAt || durationS === undefined || durationS <= 0) return undefined;
  const reference = numberOf(
    path(
      measured,
      "measuredValueExtension",
      "measuredValueExtended",
      "basicDataReferenceValue",
      "travelTimeData",
      "travelTime",
      "duration",
    ),
  );
  const result: TravelTimeMeasurement = { siteId, durationS, measuredAt };
  if (reference !== undefined && reference > 0) result.referenceS = reference;
  const quality = Number(travelTime?.attrs.supplierCalculatedDataQuality);
  if (Number.isFinite(quality)) result.quality = quality;
  return result;
}

// --- site table ---------------------------------------------------------------------------

let siteTable: { loadedAt: number; sites: Map<string, NdwSite> } | undefined;
let siteTableLoading: Promise<Map<string, NdwSite>> | undefined;

async function loadSiteTable(ctx: SourceContext): Promise<Map<string, NdwSite>> {
  if (siteTable && ctx.now() - siteTable.loadedAt < SITE_TABLE_TTL_MS) return siteTable.sites;
  siteTableLoading ??= (async () => {
    const sites = new Map<string, NdwSite>();
    const stream = await fetchStream(`${BASE}/measurement_current.xml.gz`, {
      userAgent: ctx.userAgent,
    });
    await streamRecords(stream, "measurementSiteRecord", (record) => {
      const site = parseSiteRecord(record);
      if (site) sites.set(site.id, site);
    });
    siteTable = { loadedAt: ctx.now(), sites };
    ctx.log(`ndw: site table loaded (${sites.size} sites)`);
    return sites;
  })().finally(() => {
    siteTableLoading = undefined;
  });
  return siteTableLoading;
}

// --- geometry helpers -----------------------------------------------------------------------

/** Cuts the matched edges/shape down to the stretch [fromM, toM] along the match. */
function sliceMatch(match: MatchResult, fromM: number, toM: number) {
  const edges = [];
  let pos = 0;
  let firstShape = Number.POSITIVE_INFINITY;
  let lastShape = 0;
  for (const edge of match.edges) {
    const start = pos;
    pos += edge.lengthM;
    if (pos < fromM || start > toM) continue;
    edges.push(edge);
    firstShape = Math.min(firstShape, edge.beginShapeIndex);
    lastShape = Math.max(lastShape, edge.endShapeIndex);
  }
  const shape = Number.isFinite(firstShape) ? match.shape.slice(firstShape, lastShape + 1) : [];
  return { edges, shape };
}

// --- sources ------------------------------------------------------------------------------

const ndwInfo = {
  country: "NL",
  publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
  license: "NDW open data terms (free reuse, attribution)",
  attribution: "© NDW",
  homepage: "https://opendata.ndw.nu",
} as const;

interface Budget {
  remaining: number;
}

/** Matches a site, spending budget only on cache misses. Returns undefined when skipped. */
async function matchSite<T = never>(
  ctx: SourceContext,
  site: NdwSite,
  budget: Budget,
  decode?: (packed: PackedMatch) => T,
) {
  const req =
    site.kind === "point"
      ? { coords: site.line, options: { searchRadiusM: 30, breakageDistanceM: 8000 } }
      : {
          coords: site.line,
          options: { searchRadiusM: 30, breakageDistanceM: 8000 },
          expectedLengthM: site.lengthM,
        };
  const cached = ctx.matcher.cached(req, decode);
  if (cached === null) {
    if (budget.remaining <= 0) return undefined;
    budget.remaining--;
    return ctx.matcher.match(req);
  }
  return cached;
}

export function createNdwSpeedSource(): TrafficSource {
  return {
    info: {
      id: "ndw-speed",
      name: "NDW – loop detector speeds",
      provides: ["flow"],
      pollIntervalS: 120,
      ...ndwInfo,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await loadSiteTable(ctx);
      const measurements: SpeedMeasurement[] = [];
      const stream = await fetchStream(`${BASE}/trafficspeed.xml.gz`, { userAgent: ctx.userAgent });
      const now = ctx.now();
      let stale = 0;
      await streamRecords(stream, "siteMeasurements", (node) => {
        const m = parseSpeedMeasurement(node);
        if (!m) return;
        if (isFresh(m.measuredAt, now)) measurements.push(m);
        else stale++;
      });
      if (stale) ctx.log(`ndw-speed: ignored ${stale} measurements older than 15 min`);

      const snapshot = emptySnapshot();
      snapshot.itemCount = measurements.length;
      const budget = { remaining: MATCH_BUDGET_PER_POLL };
      let matchErrors = 0;

      await mapConcurrent(measurements, 8, async (m) => {
        const site = sites.get(m.siteId);
        if (site?.kind !== "point") return;
        let match: MatchResult | undefined;
        try {
          match = await matchSite(ctx, site, budget);
        } catch {
          matchErrors++;
          return;
        }
        if (!match) return;
        const { edges, shape } = sliceMatch(
          match,
          site.offsetM - DETECTOR_REACH_M,
          site.offsetM + DETECTOR_REACH_M,
        );
        if (!edges.length || shape.length < 2) return;
        snapshot.matchedCount++;

        const freeFlowKph = edges[0]?.speedLimitKph ?? edges[0]?.speedKph;
        const segment: FlowSegment = {
          id: `ndw-speed:${site.id}`,
          source: "ndw-speed",
          speedKph: Math.round(m.speedKph),
          level: flowLevel(m.speedKph, freeFlowKph),
          measuredAt: m.measuredAt,
          geometry: { type: "LineString", coordinates: shape },
        };
        if (freeFlowKph) segment.freeFlowKph = freeFlowKph;
        if (edges[0]?.roadClass) segment.roadClass = edges[0].roadClass;
        snapshot.flow.push(compactFlow(segment));

        for (const edge of edges) {
          const limit = edge.speedLimitKph ?? edge.speedKph;
          // Only slow-downs are written to the router; free flow keeps Valhalla's own speeds.
          if (m.speedKph < limit * 0.85) {
            snapshot.edgeSpeeds.set(edge.id, {
              speedKph: m.speedKph,
              freeFlowKph: limit,
              origin: segment.id,
            });
          }
        }
      });
      if (matchErrors) ctx.log(`ndw-speed: ${matchErrors} map-matching requests failed`);
      if (budget.remaining <= 0) ctx.log("ndw-speed: match budget used up, more sites next poll");
      return snapshot;
    },
  };
}

export function createNdwTravelTimeSource(): TrafficSource {
  return {
    info: {
      id: "ndw-traveltime",
      name: "NDW – travel times",
      provides: ["flow"],
      pollIntervalS: 120,
      ...ndwInfo,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await loadSiteTable(ctx);
      const measurements: TravelTimeMeasurement[] = [];
      const stream = await fetchStream(`${BASE}/traveltime.xml.gz`, { userAgent: ctx.userAgent });
      const now = ctx.now();
      let stale = 0;
      await streamRecords(stream, "siteMeasurements", (node) => {
        const m = parseTravelTime(node);
        if (!m) return;
        if (isFresh(m.measuredAt, now)) measurements.push(m);
        else stale++;
      });
      if (stale) ctx.log(`ndw-traveltime: ignored ${stale} measurements older than 15 min`);

      const snapshot = emptySnapshot();
      snapshot.itemCount = measurements.length;
      const budget = { remaining: MATCH_BUDGET_PER_POLL };
      let matchErrors = 0;

      // On a warm cache all ~60k awaits run as microtasks, blocking the HTTP server.
      // Pause all workers together: a later site mustn't overtake an earlier one on
      // the same edge. Once there's a miss, keep the original completion order.
      let pause: Promise<void> | undefined;
      await mapConcurrent(measurements, 8, async (m, i) => {
        if (i > 0 && i % 1024 === 0 && budget.remaining === MATCH_BUDGET_PER_POLL) {
          pause = setImmediate().then(() => {
            pause = undefined;
          });
        }
        if (pause) await pause;
        if (ctx.graphSignal.aborted) return;
        const site = sites.get(m.siteId);
        if (site?.kind !== "itinerary") return;
        // Ignore very low-quality estimates
        if (m.quality !== undefined && m.quality < 25) return;
        let match: MatchResult | FlowLine | undefined;
        try {
          match = await matchSite(ctx, site, budget, unpackFlowLine);
        } catch {
          matchErrors++;
          return;
        }
        if (!match || ("shape" in match && match.shape.length < 2)) return;
        snapshot.matchedCount++;

        const speedKph = (site.lengthM / m.durationS) * 3.6;
        const freeFlowKph = m.referenceS ? (site.lengthM / m.referenceS) * 3.6 : undefined;
        const segment: Omit<FlowSegment, "geometry"> = {
          id: `ndw-traveltime:${site.id}`,
          source: "ndw-traveltime",
          speedKph: Math.round(speedKph),
          level: flowLevel(speedKph, freeFlowKph),
          measuredAt: m.measuredAt,
        };
        if (freeFlowKph) segment.freeFlowKph = Math.round(freeFlowKph);
        const roadClass = "coords" in match ? match.roadClass : match.edges[0]?.roadClass;
        if (roadClass) segment.roadClass = roadClass;
        if ("coords" in match) {
          snapshot.flow.push({ ...segment, coords: match.coords });
        } else {
          const line: FlowSegment = {
            ...segment,
            geometry: { type: "LineString", coordinates: match.shape },
          };
          for (const part of splitFlow(line, connectedParts(match)))
            snapshot.flow.push(compactFlow(part));
        }

        // Travel times include waiting at junctions, which Valhalla models separately. So we
        // don't write the raw speed; we scale Valhalla's own edge speed by the slow-down ratio.
        const ratio = m.referenceS ? m.referenceS / m.durationS : undefined;
        if (ratio === undefined || ratio >= 0.85) return;
        const addSpeed = (id: number, speed: number) => {
          snapshot.edgeSpeeds.set(id, {
            speedKph: Math.max(3, speed * ratio),
            freeFlowKph: speed,
            origin: segment.id,
          });
        };
        if ("coords" in match) match.forEachEdge(addSpeed);
        else for (const edge of match.edges) addSpeed(edge.id, edge.speedKph);
      });
      ctx.graphSignal.throwIfAborted();
      if (matchErrors) ctx.log(`ndw-traveltime: ${matchErrors} map-matching requests failed`);
      if (budget.remaining <= 0)
        ctx.log("ndw-traveltime: match budget used up, more sites next poll");
      return snapshot;
    },
  };
}
