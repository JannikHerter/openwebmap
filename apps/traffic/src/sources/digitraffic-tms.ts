import { type FlowSegment, flowLevel, type Position } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import type { Matcher } from "../matcher.ts";
import { lineLengthM } from "../polyline.ts";
import type { LocatedEdge, MatchedEdge } from "../valhalla.ts";
import { MIN_FLOW_PER_H } from "./cita-flow.ts";
import {
  addSlowEdge,
  cutLine,
  type Detector,
  type Heading,
  linkDetectors,
  MAX_VALUE_AGE_MS,
  offsetM,
  REACH_M,
  referenceSpeed,
  splitLink,
} from "./detectors.ts";
import { fetchDigitraffic } from "./digitraffic.ts";
import {
  emptySnapshot,
  flowCompactor,
  mapConcurrent,
  type SourceSnapshot,
  type TrafficSource,
} from "./types.ts";

/**
 * Speeds of Fintraffic's ~500 traffic measurement stations (TMS, "LAM"; Finland), Digitraffic's
 * JSON API: new every minute, no registration, CC BY 4.0.
 * https://www.digitraffic.fi/en/road-traffic/
 *
 * A station is one point for both directions of its road, with a value for each. Direction 1
 * follows the road address (Digitraffic's API description), and the station's `bearing` is that
 * direction, rounded and often 30° off. So a direction's road is the edge at the station that has
 * the station's road number and heads that way (`stationEdge`): on a dual carriageway that is the
 * right one, however close the other is. Stations less than 5 km apart also cover the road
 * between them (`tmsSnapshot`).
 *
 * Quirks:
 * - A few bearings point the wrong way (250° on a road whose other stations have 45–85°). Such a
 *   station's jams would be drawn on the opposite carriageway: it is left out (`withoutTurned`).
 * - Finland lowers most limits above 80 km/h in winter, and OSM often has only the summer one.
 *   The feed gives each speed as a share of the station's free-flow speed too, so a slow-down is
 *   measured against that, not against the limit.
 * - Values are means of the last 5 minutes, up to 10 minutes old. A direction without
 *   vehicles keeps its last value and an old time.
 */

const API = "https://tie.digitraffic.fi/api/tms/v1/stations";
/** Stations change a few times a year. */
const STATIONS_EVERY_MS = 24 * 3600_000;
/** The station stands beside the road, its point can be on either side of two carriageways. */
const SNAP_M = 40;
/** The bearing is rough, but a road's other direction and a crossing road are 90° or more off. */
const MAX_TURN_DEG = 60;
/** An edge longer than this says too little about its other end to slow all of it. */
const MAX_EDGE_M = 2 * REACH_M;
/** How far apart two stations of a road can be to compare their bearings: roads turn. */
const COMPARE_M = 60_000;

interface StationFeature {
  id: number;
  geometry?: { type?: string; coordinates?: number[] } | null;
  properties?: { name?: string; bearing?: number | null; collectionStatus?: string };
}

const headingOf = (degrees: number): Heading => [
  Math.sin((degrees * Math.PI) / 180),
  Math.cos((degrees * Math.PI) / 180),
];

export interface TmsStation {
  id: number;
  road: string;
  position: Position;
  bearing: number;
}

/** Stations that can be placed: a road number (the name starts with it, "vt4_…") and a bearing. */
export function parseTmsStations(json: unknown): TmsStation[] {
  const features = (json as { features?: StationFeature[] } | null)?.features;
  if (!Array.isArray(features)) throw new Error("digitraffic-tms: no list of stations");
  return features.flatMap((f) => {
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const road = /^[a-z]{2}(\d+)[_ ]/i.exec(f.properties?.name ?? "")?.[1];
    const bearing = f.properties?.bearing;
    if (lon === undefined || lat === undefined || !road || typeof bearing !== "number") return [];
    if (f.properties?.collectionStatus !== "GATHERING") return [];
    return [{ id: f.id, road, position: [lon, lat] as Position, bearing }];
  });
}

/**
 * The stations whose bearing agrees with their road's other stations nearby: between two of them
 * the road address increases one way, so both bearings lead from the one to the other, or
 * neither. A bearing across that line says nothing, and a station without neighbours stays.
 */
export function withoutTurned(stations: readonly TmsStation[]): TmsStation[] {
  return stations.filter((a) => {
    let votes = 0;
    for (const b of stations) {
      if (b === a || b.road !== a.road) continue;
      const [x, y] = offsetM(a.position, b.position);
      const distance = Math.hypot(x, y);
      if (distance === 0 || distance > COMPARE_M) continue;
      const along = (s: TmsStation) => {
        const [east, north] = headingOf(s.bearing);
        return (east * x + north * y) / distance;
      };
      if (Math.abs(along(a)) < 0.5 || Math.abs(along(b)) < 0.5) continue;
      votes += Math.sign(along(a)) === Math.sign(along(b)) ? 1 : -1;
    }
    return votes >= 0;
  });
}

/** One direction of a station. */
export interface StationDirection extends Detector {
  road: string;
  /** The speed of free traffic here now: the feed knows the winter speed limits. */
  freeFlowKph?: number;
}

type Measured = StationDirection & { speedKph: number; measuredAt: string };

interface SensorValue {
  name?: string;
  value?: number;
  measuredTime?: string;
}

/** Each station's two directions, with a speed where enough vehicles passed. */
export function stationDirections(
  stations: readonly TmsStation[],
  json: unknown,
): StationDirection[] {
  const data = (json as { stations?: Array<{ id: number; sensorValues?: SensorValue[] }> } | null)
    ?.stations;
  if (!Array.isArray(data)) throw new Error("digitraffic-tms: no list of values");
  const values = new Map(data.map((s) => [s.id, s.sensorValues ?? []]));
  return stations.flatMap((s) => {
    const sensors = new Map((values.get(s.id) ?? []).map((v) => [v.name, v]));
    return [1, 2].map((direction): StationDirection => {
      const d: StationDirection = {
        id: `${s.id}:${direction}`,
        chain: `${s.road}:${direction}`,
        road: s.road,
        position: s.position,
        heading: headingOf(direction === 1 ? s.bearing : s.bearing + 180),
      };
      const speedName = `KESKINOPEUS_5MIN_LIUKUVA_SUUNTA${direction}`;
      const speed = sensors.get(speedName);
      const perHour = sensors.get(`OHITUKSET_5MIN_LIUKUVA_SUUNTA${direction}`)?.value;
      const ofFreeFlow = sensors.get(`${speedName}_VVAPAAS${direction}`)?.value;
      if (!speed?.value || !speed.measuredTime || !ofFreeFlow) return d;
      if (perHour === undefined || perHour < MIN_FLOW_PER_H) return d;
      d.speedKph = speed.value;
      d.measuredAt = speed.measuredTime;
      d.freeFlowKph = Math.round((speed.value * 100) / ofFreeFlow);
      return d;
    });
  });
}

function isCurrent(d: StationDirection, now: number): d is Measured {
  return d.speedKph !== undefined && now - Date.parse(d.measuredAt ?? "") <= MAX_VALUE_AGE_MS;
}

/** The edge a direction measures: its road's number, driving its way, the nearest one. */
export function stationEdge(
  d: Pick<StationDirection, "road" | "heading">,
  near: readonly LocatedEdge[],
): LocatedEdge | undefined {
  const minCos = Math.cos((MAX_TURN_DEG * Math.PI) / 180);
  return near.find((e) => {
    if (e.heading === undefined || e.use !== "road" || !e.names.includes(d.road)) return false;
    const [east, north] = headingOf(e.heading);
    return east * d.heading[0] + north * d.heading[1] >= minCos;
  });
}

/** The road's line around the point, in driving direction, at most `REACH_M` each way. */
function lineAround(edge: LocatedEdge): Position[] {
  const way = decodePolyline(edge.polyline ?? "", 6);
  const line = edge.forward ? way : way.toReversed();
  const total = lineLengthM(line);
  const at = total * edge.percentAlong;
  return cutLine(line, Math.max(0, at - REACH_M), Math.min(total, at + REACH_M));
}

type SlowableEdge = Pick<
  MatchedEdge,
  "id" | "lengthM" | "speedKph" | "speedLimitKph" | "roadClass"
>;

/**
 * Puts the current speeds on the road. Between a station and the next one downstream each covers
 * half of the way, when the road between them is certain (`stretch.ts` checks its number: over
 * kilometres the shortest way can be a street beside the motorway). A direction without such
 * a link gets the edge its station stands at.
 */
export async function tmsSnapshot(
  directions: readonly StationDirection[],
  matcher: Pick<Matcher, "place" | "locate">,
  now: number,
): Promise<SourceSnapshot & { matchErrors: number }> {
  const snapshot = { ...emptySnapshot(), matchErrors: 0 };
  const compactFlow = flowCompactor();
  const current = directions.filter((d) => isCurrent(d, now));
  snapshot.itemCount = current.length;
  const drawn = new Set<string>();

  const add = (
    d: StationDirection,
    id: string,
    edges: readonly SlowableEdge[],
    coordinates: Position[],
  ) => {
    const first = edges[0];
    if (!first || coordinates.length < 2 || !isCurrent(d, now)) return;
    drawn.add(d.id);
    const reference = referenceSpeed(first, d.freeFlowKph);
    const segment: FlowSegment = {
      id: `digitraffic-tms:${id}`,
      source: "digitraffic-tms",
      speedKph: Math.round(d.speedKph),
      freeFlowKph: reference,
      level: flowLevel(d.speedKph, reference),
      measuredAt: d.measuredAt,
      geometry: { type: "LineString", coordinates },
    };
    if (first.roadClass) segment.roadClass = first.roadClass;
    snapshot.flow.push(compactFlow(segment));
    for (const e of edges) {
      if (e.lengthM > MAX_EDGE_M) continue;
      const free = referenceSpeed(e, d.freeFlowKph);
      addSlowEdge(snapshot.edgeSpeeds, e.id, d.speedKph, free, segment.id);
    }
  };

  const byId = new Map(directions.map((d) => [d.id, d]));
  await mapConcurrent(linkDetectors(directions), 8, async (link) => {
    const from = byId.get(link.from.id);
    const to = byId.get(link.to.id);
    if (!from || !to || !(isCurrent(from, now) || isCurrent(to, now))) return;
    try {
      const { road } = from;
      const match = await matcher.place({ from: from.position, to: to.position, road });
      if (!match) return;
      const halves = splitLink(match);
      add(from, `${from.id}>${to.id}:from`, halves.from.edges, halves.from.shape);
      add(to, `${from.id}>${to.id}:to`, halves.to.edges, halves.to.shape);
    } catch {
      snapshot.matchErrors++;
    }
  });
  await mapConcurrent(current, 8, async (d) => {
    if (drawn.has(d.id)) return;
    try {
      const edge = stationEdge(d, await matcher.locate(d.position, SNAP_M));
      if (!edge?.speedKph || !edge.lengthM) return;
      const { speedKph, lengthM } = edge;
      add(d, d.id, [{ ...edge, speedKph, lengthM }], lineAround(edge));
    } catch {
      snapshot.matchErrors++;
    }
  });
  snapshot.matchedCount = drawn.size;
  return snapshot;
}

export function createDigitrafficTmsSource(): TrafficSource {
  let stations: { at: number; list: TmsStation[] } | undefined;
  return {
    info: {
      id: "digitraffic-tms",
      name: "Digitraffic – liikenteen mittausasemat (LAM)",
      country: "FI",
      publisher: "Fintraffic",
      license: "CC BY 4.0",
      attribution: "Fintraffic / digitraffic.fi (CC BY 4.0)",
      homepage: "https://www.digitraffic.fi/en/road-traffic/",
      provides: ["flow"],
      pollIntervalS: 300,
    },
    async poll(ctx): Promise<SourceSnapshot> {
      if (!stations || ctx.now() - stations.at >= STATIONS_EVERY_MS) {
        try {
          const list = withoutTurned(parseTmsStations(await fetchDigitraffic(API, ctx)));
          stations = { at: ctx.now(), list };
        } catch (err) {
          // yesterday's stations are still there: try again with the next poll
          if (!stations) throw err;
          ctx.log(`digitraffic-tms: keeping the known stations: ${(err as Error).message}`);
        }
      }
      const directions = stationDirections(
        stations.list,
        await fetchDigitraffic(`${API}/data`, ctx),
      );
      const { matchErrors, ...result } = await tmsSnapshot(directions, ctx.matcher, ctx.now());
      if (matchErrors) ctx.log(`digitraffic-tms: ${matchErrors} map-matching requests failed`);
      return result;
    },
  };
}
