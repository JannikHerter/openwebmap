import { type FlowSegment, flowLevel, type Position } from "@openwebmap/shared";
import { describeError } from "@openwebmap/shared/errors";
import { parsePosList } from "../datex3.ts";
import { addSpeed } from "../edge-speeds.ts";
import { PreparedMatch } from "../matcher.ts";
import { CoordPool, lineLengthM } from "../polyline.ts";
import type { RoadPoint } from "../road-point.ts";
import { connectedParts, type MatchedEdge, type MatchResult, splitFlow } from "../valhalla.ts";
import {
  child,
  childrenNamed,
  descendants,
  fetchStream,
  numberOf,
  path,
  streamRecords,
  textOf,
  type XmlNode,
} from "../xml.ts";
import { addSlowEdge, REACH_M, referenceSpeed } from "./detectors.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  flowCompactor,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * NDW (Nationaal Dataportaal Wegverkeer, Netherlands) open data — DATEX II 3.6, profile
 * "Verkeersdata NL". Two pairs of files, each a site table and the values of the last minute:
 *
 * - snelheden_en_intensiteiten_*: speeds and flows of ~21k detector sites, points with the
 *   driving direction. A value has only an index: the site table says which lane and
 *   vehicles it is for.
 * - reistijden_*: travel times of ~67k stretches (lines) incl. a free-flow reference. These
 *   are partly based on floating-car data and also cover urban roads.
 */

const BASE = "https://opendata.ndw.nu";
const SITE_TABLE_TTL_MS = 24 * 3600_000;
/** Max new (uncached) map-matching requests per poll, so the first start doesn't flood Valhalla. */
const MATCH_BUDGET_PER_POLL = 4000;
/**
 * With fewer vehicles in the minute a speed is shown, but not routed with: often it is one truck.
 * On 2026-12-24 such "slow" main road detectors read 22 km/h (median) less than the travel
 * times over the same road; `miv` has the same limit.
 */
const MIN_VEHICLES = 3;
/**
 * Longer travel times are left out: some 1,000 run over whole motorways, up to 196 km, and the mean
 * of such a route says nothing about any place on it. Shorter ones cover the same roads.
 */
const MAX_STRETCH_M = 20_000;
/** An edge longer than this per detector on it is mostly road nobody measures. */
const MAX_EDGE_M = 2 * REACH_M;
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

// --- parsers --------------------------------------------------------------------------------

/** Where a lane's values for all vehicles together are among a site's values. */
export interface LaneIndexes {
  speed: string;
  flow: string;
}

export interface DetectorSite extends RoadPoint {
  id: string;
  lanes: readonly LaneIndexes[];
  /** On an exit or entry, which near the junction is a lane of the main road in OSM. */
  slipRoad: boolean;
}

/** Parses one `measurementSite` of the detectors' site table. */
export function parseDetectorSite(site: XmlNode): DetectorSite | undefined {
  const { id } = site.attrs;
  const location = child(site, "measurementSiteLocation");
  const carriageway = textOf(
    path(location, "supplementaryPositionalDescription", "carriageway", "carriageway"),
  );
  const slipRoad = carriageway === "exitSlipRoad" || carriageway === "entrySlipRoad";
  const point = child(location, "pointByCoordinates");
  const lat = numberOf(path(point, "pointCoordinates", "latitude"));
  const lon = numberOf(path(point, "pointCoordinates", "longitude"));
  const bearing = numberOf(child(point, "bearing"));
  if (!id || lat === undefined || lon === undefined || bearing === undefined) return undefined;

  const lanes = new Map<string, Partial<LaneIndexes>>();
  for (const item of childrenNamed(site, "measurementSpecificCharacteristics")) {
    const what = child(item, "measurementSpecificCharacteristics");
    // the other values are the same vehicles again, by length
    const vehicles = path(what, "specificVehicleCharacteristics", "vehicleType");
    if (textOf(vehicles) !== "anyVehicle" || !item.attrs.index) continue;
    const lane = child(what, "specificLane");
    // a hard shoulder has a usage instead of a number
    const key = textOf(child(lane, "laneNumber")) ?? textOf(child(lane, "laneUsage")) ?? "";
    const indexes = lanes.get(key) ?? {};
    lanes.set(key, indexes);
    const type = textOf(child(what, "specificMeasurementValueType"));
    if (type === "trafficSpeed") indexes.speed = item.attrs.index;
    else if (type === "trafficFlow") indexes.flow = item.attrs.index;
  }
  const complete = [...lanes.values()].flatMap(({ speed, flow }) =>
    speed && flow ? [{ speed, flow }] : [],
  );
  return complete.length
    ? {
        id,
        position: [lon, lat],
        bearing: ((bearing % 360) + 360) % 360,
        lanes: complete,
        slipRoad,
      }
    : undefined;
}

export interface TravelTimeSite {
  id: string;
  line: Position[];
  lengthM: number;
}

/** Parses one `measurementSite` of the travel times' site table. */
export function parseTravelTimeSite(site: XmlNode): TravelTimeSite | undefined {
  const { id } = site.attrs;
  const line: Position[] = [];
  let lengthM = 0;
  for (const item of childrenNamed(
    child(site, "measurementSiteLocation"),
    "locationContainedInItinerary",
  )) {
    const location = child(item, "location");
    const part = parsePosList(textOf(path(location, "gmlLineString", "posList")), "EPSG:4326");
    if (part.length < 2) return undefined;
    const last = line[line.length - 1];
    const joined = last && last[0] === part[0]?.[0] && last[1] === part[0]?.[1];
    line.push(...(joined ? part.slice(1) : part));
    lengthM +=
      numberOf(path(location, "supplementaryPositionalDescription", "lengthAffected")) ?? 0;
  }
  if (!id || line.length < 2 || lengthM <= 0 || lengthM > MAX_STRETCH_M) return undefined;
  return { id, line, lengthM };
}

/** The site and time of one `siteMeasurements`. */
function measurementOf(node: XmlNode): { siteId: string; measuredAt: string } | undefined {
  const siteId = child(node, "measurementSiteReference")?.attrs.id;
  const measuredAt = textOf(path(node, "measurementTimeDefault", "timeValue"));
  return siteId && measuredAt ? { siteId, measuredAt } : undefined;
}

export interface SpeedMeasurement {
  siteId: string;
  speedKph: number;
  /** Vehicles in the minute, all lanes. */
  vehicles: number;
  measuredAt: string;
}

/**
 * The mean speed of the vehicles that passed a site: each lane's, weighted with its vehicles. A
 * lane without vehicles has the speed -1 or 0.
 */
export function parseSpeedMeasurement(
  node: XmlNode,
  lanesOf: (siteId: string) => readonly LaneIndexes[] | undefined,
): SpeedMeasurement | undefined {
  const measurement = measurementOf(node);
  const lanes = measurement && lanesOf(measurement.siteId);
  if (!lanes) return undefined;
  const values = new Map(
    childrenNamed(node, "physicalQuantity").map((q) => [
      q.attrs.index,
      path(q, "physicalQuantity", "basicData"),
    ]),
  );
  let weighted = 0;
  let vehicles = 0;
  for (const lane of lanes) {
    const speed = numberOf(path(values.get(lane.speed), "averageVehicleSpeed", "speed")) ?? 0;
    const perHour = numberOf(path(values.get(lane.flow), "vehicleFlow", "vehicleFlowRate")) ?? 0;
    if (speed <= 0 || perHour <= 0) continue;
    weighted += speed * (perHour / 60);
    vehicles += perHour / 60;
  }
  return vehicles > 0 ? { ...measurement, speedKph: weighted / vehicles, vehicles } : undefined;
}

export interface TravelTimeMeasurement {
  siteId: string;
  durationS: number;
  referenceS?: number;
  quality?: number;
  measuredAt: string;
}

export function parseTravelTime(node: XmlNode): TravelTimeMeasurement | undefined {
  const measurement = measurementOf(node);
  const data = descendants(node, "basicData")[0];
  const travelTime = child(data, "travelTime");
  const durationS = numberOf(child(travelTime, "duration"));
  if (!measurement || durationS === undefined || durationS <= 0) return undefined;
  const result: TravelTimeMeasurement = { ...measurement, durationS };
  const reference = numberOf(path(data, "normallyExpectedTravelTime", "duration"));
  if (reference !== undefined && reference > 0) result.referenceS = reference;
  const quality = Number(travelTime?.attrs.supplierCalculatedDataQuality);
  if (Number.isFinite(quality)) result.quality = quality;
  return result;
}

// --- feeds ------------------------------------------------------------------------------------

/** The site table `file`, loaded once a day. While NDW doesn't answer, the known one stays. */
function siteTable<S extends { id: string }>(
  file: string,
  newParser: () => (n: XmlNode) => S | undefined,
) {
  let known: { loadedAt: number; sites: Map<string, S> } | undefined;
  return async (ctx: SourceContext): Promise<Map<string, S>> => {
    if (known && ctx.now() - known.loadedAt < SITE_TABLE_TTL_MS) return known.sites;
    try {
      const sites = new Map<string, S>();
      const parse = newParser();
      const stream = await fetchStream(`${BASE}/${file}`, { userAgent: ctx.userAgent });
      await streamRecords(stream, "measurementSite", (node) => {
        const site = parse(node);
        if (site) sites.set(site.id, site);
      });
      if (!sites.size) throw new Error(`${file} has no sites`);
      known = { loadedAt: ctx.now(), sites };
      ctx.log(`ndw: ${sites.size} sites loaded from ${file}`);
    } catch (err) {
      if (!known) throw err;
      ctx.log(`ndw: keeping the known sites: ${describeError(err)}`);
    }
    return known.sites;
  };
}

/** The current measurements in `file`. */
async function readMeasurements<M extends { measuredAt: string }>(
  ctx: SourceContext,
  source: string,
  file: string,
  parse: (node: XmlNode) => M | undefined,
): Promise<M[]> {
  const measurements: M[] = [];
  const stream = await fetchStream(`${BASE}/${file}`, { userAgent: ctx.userAgent });
  const now = ctx.now();
  let stale = 0;
  await streamRecords(stream, "siteMeasurements", (node) => {
    const m = parse(node);
    if (!m) return;
    if (isFresh(m.measuredAt, now)) measurements.push(m);
    else stale++;
  });
  if (stale) ctx.log(`${source}: ignored ${stale} measurements older than 15 min`);
  return measurements;
}

/** Matches each measurement's site and hands the matches to `use`. */
async function withMatches<M extends { siteId: string }, S>(
  ctx: SourceContext,
  source: string,
  measurements: readonly M[],
  sites: ReadonlyMap<string, S>,
  matcher: {
    cached(site: S): MatchResult | undefined | null;
    match(site: S): Promise<MatchResult | undefined>;
  },
  use: (m: M, site: S, match: MatchResult) => void,
): Promise<void> {
  let budget = MATCH_BUDGET_PER_POLL;
  let errors = 0;
  await mapConcurrent(measurements, 8, async (m) => {
    const site = sites.get(m.siteId);
    if (!site) return;
    let match = matcher.cached(site);
    if (match === null) {
      if (budget <= 0) return;
      budget--;
      try {
        match = await matcher.match(site);
      } catch {
        errors++;
        return;
      }
    }
    if (match && match.shape.length >= 2) use(m, site, match);
  });
  if (errors) ctx.log(`${source}: ${errors} map-matching requests failed`);
  if (budget <= 0) ctx.log(`${source}: match budget used up, more sites next poll`);
}

// --- sources ------------------------------------------------------------------------------

const ndwInfo = {
  country: "NL",
  publisher: "Nationaal Dataportaal Wegverkeer (NDW)",
  license: "NDW open data terms (free reuse, attribution)",
  attribution: "© NDW",
  homepage: "https://opendata.ndw.nu",
} as const;

/** `parseDetectorSite`, sharing the lanes: 21k sites have some 65 different layouts. */
function detectorSites() {
  const layouts = new Map<string, readonly LaneIndexes[]>();
  return (node: XmlNode): DetectorSite | undefined => {
    const site = parseDetectorSite(node);
    if (!site) return undefined;
    const key = JSON.stringify(site.lanes);
    const lanes = layouts.get(key) ?? site.lanes;
    layouts.set(key, lanes);
    return { ...site, lanes };
  };
}

export function createNdwSpeedSource(): TrafficSource {
  const loadSites = siteTable(
    "snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz",
    detectorSites,
  );
  return {
    info: {
      id: "ndw-speed",
      name: "NDW – loop detector speeds",
      provides: ["flow"],
      pollIntervalS: 120,
      ...ndwInfo,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await loadSites(ctx);
      const measurements = await readMeasurements(
        ctx,
        "ndw-speed",
        "snelheden_en_intensiteiten_meetgegevens.xml.gz",
        (node) => parseSpeedMeasurement(node, (id) => sites.get(id)?.lanes),
      );
      const snapshot = emptySnapshot();
      const compactFlow = flowCompactor();
      snapshot.itemCount = measurements.length;
      /** Per edge: its detectors, the sum of 1 / speed, and the slowest one. */
      const measured = new Map<
        number,
        { edge: MatchedEdge; count: number; pace: number; slowest: number; origin: string }
      >();

      const matcher = {
        cached: (site: DetectorSite) => ctx.matcher.cachedPoint(site),
        match: (site: DetectorSite) => ctx.matcher.placePoint(site),
      };
      await withMatches(ctx, "ndw-speed", measurements, sites, matcher, (m, site, match) => {
        const edge = match.edges[0];
        if (!edge) return;
        snapshot.matchedCount++;
        const freeFlowKph = referenceSpeed(edge);
        const segment: FlowSegment = {
          id: `ndw-speed:${site.id}`,
          source: "ndw-speed",
          speedKph: Math.round(m.speedKph),
          freeFlowKph,
          level: flowLevel(m.speedKph, freeFlowKph),
          measuredAt: m.measuredAt,
          geometry: { type: "LineString", coordinates: match.shape },
        };
        if (edge.roadClass) segment.roadClass = edge.roadClass;
        snapshot.flow.push(compactFlow(segment));

        // a queue at an exit is not a jam on the motorway beside it
        if (m.vehicles < MIN_VEHICLES || (site.slipRoad && edge.use === "road")) return;
        const known = measured.get(edge.id);
        const slowest = !known || m.speedKph < known.slowest;
        measured.set(edge.id, {
          edge,
          count: (known?.count ?? 0) + 1,
          pace: (known?.pace ?? 0) + 1 / m.speedKph,
          slowest: slowest ? m.speedKph : known.slowest,
          origin: slowest ? segment.id : known.origin,
        });
      });

      // A motorway edge is often kilometres long, with a detector every 500 m: the time it takes
      // is the mean of their paces. The slowest one alone would stretch a short jam to all of it.
      for (const { edge, count, pace, origin } of measured.values()) {
        if (edge.lengthM > count * MAX_EDGE_M) continue;
        addSlowEdge(snapshot.edgeSpeeds, edge, count / pace, referenceSpeed(edge), origin);
      }
      return snapshot;
    },
  };
}

const MATCH_OPTIONS = Object.freeze({ searchRadiusM: 30, breakageDistanceM: 8000 });

interface PreparedSite {
  id: string;
  lengthM: number;
  req: PreparedMatch;
}

/** `parseTravelTimeSite` as kept between polls. */
function travelTimeSites() {
  const lines = new CoordPool();
  return (node: XmlNode): PreparedSite | undefined => {
    const site = parseTravelTimeSite(node);
    if (!site) return undefined;
    const { id, line, lengthM } = site;
    // a few lines cover only a part of their stretch
    const expectedLengthM = Math.min(lengthM, lineLengthM(line));
    const req = new PreparedMatch({ coords: line, options: MATCH_OPTIONS, expectedLengthM }, lines);
    return { id, lengthM, req };
  };
}

/** The mean speed Valhalla plans with over a match, NaN without one. */
function plannedSpeedKph(match: MatchResult): number {
  let lengthM = 0;
  let pace = 0;
  for (const edge of match.edges) {
    lengthM += edge.lengthM;
    pace += edge.lengthM / edge.speedKph;
  }
  return lengthM / pace;
}

export function createNdwTravelTimeSource(): TrafficSource {
  const loadSites = siteTable("reistijden_configuratie_meetlocaties.xml.gz", travelTimeSites);
  return {
    info: {
      id: "ndw-traveltime",
      name: "NDW – travel times",
      provides: ["flow"],
      pollIntervalS: 120,
      ...ndwInfo,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      const sites = await loadSites(ctx);
      const measurements = await readMeasurements(
        ctx,
        "ndw-traveltime",
        "reistijden_meetgegevens.xml.gz",
        parseTravelTime,
      );
      const snapshot = emptySnapshot();
      const compactFlow = flowCompactor();
      snapshot.itemCount = measurements.length;
      // Ignore very low-quality estimates
      const usable = measurements.filter((m) => m.quality === undefined || m.quality >= 25);
      /** By edge: how much of it the stretch covers that decides about it, slow or not. */
      const coveredM = new Map<number, number>();

      const matcher = {
        cached: (site: PreparedSite) => ctx.matcher.cached(site.req),
        match: (site: PreparedSite) => ctx.matcher.match(site.req),
      };
      await withMatches(ctx, "ndw-traveltime", usable, sites, matcher, (m, site, match) => {
        snapshot.matchedCount++;
        const speedKph = (site.lengthM / m.durationS) * 3.6;
        const freeFlowKph = m.referenceS ? (site.lengthM / m.referenceS) * 3.6 : undefined;
        const segment: FlowSegment = {
          id: `ndw-traveltime:${site.id}`,
          source: "ndw-traveltime",
          speedKph: Math.round(speedKph),
          level: flowLevel(speedKph, freeFlowKph),
          measuredAt: m.measuredAt,
          geometry: { type: "LineString", coordinates: match.shape },
        };
        if (freeFlowKph) segment.freeFlowKph = Math.round(freeFlowKph);
        if (match.edges[0]?.roadClass) segment.roadClass = match.edges[0].roadClass;
        for (const part of splitFlow(segment, connectedParts(match)))
          snapshot.flow.push(compactFlow(part));

        // Only a stretch that is slower than usual gets a live speed: then its edges together
        // take the time measured. Valhalla's own speeds already hold the usual waits in town,
        // so scaling them by reference / current would count those twice.
        // (loops and cameras come without a usual time: they say nothing about that)
        if (!m.referenceS) return;
        const slower = m.referenceS / m.durationS < 0.85;
        const measuredKph = (Math.max(site.lengthM, match.lengthM) / m.durationS) * 3.6;
        const ratio = slower ? measuredKph / plannedSpeedKph(match) : 1;
        // Consecutive edges of this measurement often share a free-flow speed. They get
        // exactly the same slow-down and origin, so one immutable record serves the run.
        let speed: EdgeSpeed | undefined;
        for (const edge of match.edges) {
          // a long edge isn't slowed by a stretch that waits at its end when another covers more
          const most = coveredM.get(edge.id) ?? 0;
          if (edge.lengthM < most) continue;
          if (edge.lengthM > most) {
            coveredM.set(edge.id, edge.lengthM);
            snapshot.edgeSpeeds.delete(edge.id);
          }
          if (!(ratio < 1)) continue;
          if (!speed || !Object.is(speed.freeFlowKph, edge.speedKph)) {
            speed = {
              speedKph: Math.max(3, edge.speedKph * ratio),
              freeFlowKph: edge.speedKph,
              origin: segment.id,
            };
          }
          addSpeed(snapshot.edgeSpeeds, edge.id, speed);
        }
      });
      return snapshot;
    },
  };
}
