import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { decodePolyline, encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { lineLengthM } from "./polyline.ts";

export interface MatchedEdge {
  /** Valhalla GraphId of the directed edge. */
  id: number;
  wayId: number;
  lengthM: number;
  /** Speed Valhalla plans with without live traffic: `match` sends no `date_time`. */
  speedKph: number;
  speedLimitKph?: number;
  roadClass?: string;
  use?: string;
  beginShapeIndex: number;
  endShapeIndex: number;
  /** Road names and numbers, if `MatchOptions.names` asked for them. */
  names?: string[];
}

export interface MatchResult {
  edges: MatchedEdge[];
  shape: Position[];
  lengthM: number;
}

/** A matched edge with what placing a stretch checks (`stretch.ts`). */
export interface TracedEdge extends MatchedEdge {
  /** Road names and numbers. */
  names: string[];
  /** The part of the edge the trace covers, 0 = its start, 1 = its end (`lengthM` is its length). */
  fromAlong: number;
  toAlong: number;
  /** One road for both directions, not a carriageway or a one-way street. */
  twoWay: boolean;
}

export interface TraceResult extends Omit<MatchResult, "edges"> {
  edges: TracedEdge[];
}

export interface MatchOptions {
  /** Max distance (m) between an input point and the road. */
  searchRadiusM?: number;
  /** Max distance (m) between two input points before the trace is split. */
  breakageDistanceM?: number;
  costing?: "auto" | "bicycle" | "pedestrian";
  /** With the edges' names. The matcher keeps such a match as JSON, three times as big. */
  names?: true;
}

interface TraceAttributesEdge {
  id?: number;
  way_id?: number;
  length?: number;
  speed?: number;
  speed_limit?: number | string;
  road_class?: string;
  use?: string;
  begin_shape_index?: number;
  end_shape_index?: number;
  names?: string[];
  source_percent_along?: number;
  target_percent_along?: number;
  traversability?: string;
}

interface TraceAttributesResponse {
  edges?: TraceAttributesEdge[];
  shape?: string;
  error?: string;
  error_code?: number;
}

/** A directed edge near a point, from Valhalla's `/locate`. */
export interface LocatedEdge {
  /** Valhalla GraphId of the directed edge (same representation as `MatchedEdge.id`). */
  id: number;
  wayId: number;
  /** Distance from the point to the edge (m). */
  distanceM: number;
  /** Where the point projects onto the edge: 0 = start node, 1 = end node. */
  percentAlong: number;
  /** Edge runs in the OSM way's direction. */
  forward: boolean;
  /**
   * OSM `bridge=yes`/`1` only: Valhalla's tag parser ignores other bridge values, so a way
   * tagged `bridge=movable` (how most movable bridges are mapped) is `false` here.
   */
  bridge: boolean;
  names: string[];
  roadClass?: string;
  /** Where the edge heads at the point, in degrees clockwise from north. */
  heading?: number;
  /** "road", "ramp", "turn_channel" … */
  use?: string;
  lengthM?: number;
  /** Speed Valhalla assumes for the edge, without live traffic. */
  speedKph?: number;
  speedLimitKph?: number;
  /** The road's line, in the OSM way's direction (see `forward`; encoded polyline, 6 digits). */
  polyline?: string;
}

interface LocateEdge {
  edge_id?: { value?: number };
  distance?: number;
  percent_along?: number;
  heading?: number;
  edge?: {
    forward?: boolean;
    bridge?: boolean;
    classification?: { classification?: string; use?: string };
    geo_attributes?: { length?: number };
    speeds?: { default?: number };
  };
  edge_info?: { way_id?: number; names?: string[]; shape?: string; speed_limit?: number | string };
}

const EDGE_ATTRIBUTES = [
  "edge.id",
  "edge.way_id",
  "edge.length", // Also returns source_percent_along and target_percent_along on partial edges.
  "edge.speed",
  "edge.speed_limit",
  "edge.road_class",
  "edge.use",
  "edge.begin_shape_index",
  "edge.end_shape_index",
  "shape",
];
const TRACED_ATTRIBUTES = [...EDGE_ATTRIBUTES, "edge.names", "edge.traversability"];

export class ValhallaClient {
  readonly baseUrl: string;
  private readonly userAgent: string;

  constructor(baseUrl: string, userAgent = "OpenWebMap") {
    this.baseUrl = baseUrl;
    this.userAgent = userAgent;
  }

  async status(): Promise<{ version?: string; tileset_last_modified?: number }> {
    const res = await fetch(`${this.baseUrl}/status`);
    if (!res.ok) throw new Error(`Valhalla status ${res.status}`);
    return (await res.json()) as { version?: string; tileset_last_modified?: number };
  }

  /**
   * Snaps a polyline to the road network with Valhalla's map matching (Meili) and returns
   * the directed edges it runs over. Returns undefined if no match was found.
   */
  async match(coords: Position[], options: MatchOptions = {}): Promise<MatchResult | undefined> {
    if (!options.names) return this.traceAttributes(coords, options, EDGE_ATTRIBUTES, () => ({}));
    const attributes = [...EDGE_ATTRIBUTES, "edge.names"];
    return this.traceAttributes(coords, options, attributes, (e) => ({ names: e.names ?? [] }));
  }

  /** Like `match`, with what `placeStretch` checks: names, the covered part, two-way or not. */
  async trace(coords: Position[], options: MatchOptions = {}): Promise<TraceResult | undefined> {
    return this.traceAttributes(coords, options, TRACED_ATTRIBUTES, (e) => ({
      names: e.names ?? [],
      fromAlong: e.source_percent_along ?? 0,
      toAlong: e.target_percent_along ?? 1,
      twoWay: e.traversability === "both",
    }));
  }

  private async traceAttributes<T extends object>(
    coords: Position[],
    options: MatchOptions,
    attributes: readonly string[],
    more: (edge: TraceAttributesEdge) => T,
  ): Promise<(Omit<MatchResult, "edges"> & { edges: Array<MatchedEdge & T> }) | undefined> {
    const body = {
      shape: coords.map(([lon, lat]) => ({ lat, lon })),
      costing: options.costing ?? "auto",
      shape_match: "map_snap",
      trace_options: {
        search_radius: options.searchRadiusM ?? 25,
        breakage_distance: options.breakageDistanceM ?? 6000,
        interpolation_distance: 10,
      },
      filters: { attributes, action: "include" },
    };

    const res = await fetch(`${this.baseUrl}/trace_attributes`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": this.userAgent },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as TraceAttributesResponse;
    if (!res.ok) {
      // 4xx (e.g. 171 "no suitable edges", 442/443 "no path") means this geometry can't be
      // matched — a normal, cacheable "no match". Only 5xx are real errors worth retrying.
      if (res.status < 500) return undefined;
      throw new Error(`Valhalla trace_attributes ${res.status}: ${json.error ?? "unknown error"}`);
    }
    if (!json.edges?.length || !json.shape) return undefined;

    const edges: Array<MatchedEdge & T> = [];
    let lengthM = 0;
    for (const e of json.edges) {
      if (typeof e.id !== "number") continue;
      const edgeLength = (e.length ?? 0) * 1000;
      lengthM += edgeLength;
      const limit = typeof e.speed_limit === "number" ? e.speed_limit : undefined;
      edges.push({
        id: e.id,
        wayId: e.way_id ?? 0,
        lengthM: edgeLength,
        speedKph: e.speed ?? 0,
        ...(limit && limit > 0 ? { speedLimitKph: limit } : {}),
        ...(e.road_class ? { roadClass: e.road_class } : {}),
        ...(e.use ? { use: e.use } : {}),
        beginShapeIndex: e.begin_shape_index ?? 0,
        endShapeIndex: e.end_shape_index ?? 0,
        ...more(e),
      });
    }
    return { edges, shape: decodePolyline(json.shape, 6), lengthM };
  }

  /**
   * The directed edges (both directions of two-way roads) within `radiusM` of a point that
   * the costing can use, nearest first. Empty when there is no road nearby.
   */
  async locate(
    [lon, lat]: Position,
    radiusM: number,
    costing: MatchOptions["costing"] = "auto",
  ): Promise<LocatedEdge[]> {
    const res = await fetch(`${this.baseUrl}/locate`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": this.userAgent },
      // verbose: without it the edges carry no GraphId
      body: JSON.stringify({ locations: [{ lat, lon, radius: radiusM }], costing, verbose: true }),
    });
    const json = (await res.json()) as Array<{ edges?: LocateEdge[] | null }> | { error?: string };
    if (!res.ok) {
      // 4xx: nothing to locate here (cacheable); 5xx: retry next poll
      if (res.status < 500) return [];
      const error = Array.isArray(json) ? undefined : json.error;
      throw new Error(`Valhalla locate ${res.status}: ${error ?? "unknown error"}`);
    }
    const found = Array.isArray(json) ? (json[0]?.edges ?? []) : [];
    const edges: LocatedEdge[] = [];
    for (const e of found) {
      const id = e.edge_id?.value;
      if (typeof id !== "number" || typeof e.distance !== "number") continue;
      const roadClass = e.edge?.classification?.classification;
      const limit = e.edge_info?.speed_limit;
      edges.push({
        id,
        wayId: e.edge_info?.way_id ?? 0,
        distanceM: e.distance,
        percentAlong: e.percent_along ?? 0,
        forward: e.edge?.forward ?? true,
        bridge: e.edge?.bridge === true,
        names: e.edge_info?.names ?? [],
        ...(roadClass ? { roadClass } : {}),
        ...(e.heading !== undefined ? { heading: e.heading } : {}),
        ...(e.edge?.classification?.use ? { use: e.edge.classification.use } : {}),
        ...(e.edge?.geo_attributes?.length ? { lengthM: e.edge.geo_attributes.length } : {}),
        ...(e.edge?.speeds?.default ? { speedKph: e.edge.speeds.default } : {}),
        ...(typeof limit === "number" && limit > 0 ? { speedLimitKph: limit } : {}),
        ...(e.edge_info?.shape ? { polyline: e.edge_info.shape } : {}),
      });
    }
    return edges.sort((a, b) => a.distanceM - b.distanceM);
  }
}

/**
 * The matched road as connected pieces. Where Valhalla couldn't follow the input (breakage)
 * it returns the pieces as one shape, which drew straight lines across water and blocks;
 * consecutive edges whose shapes don't meet (more than `joinM` apart) start a new piece.
 */
export function connectedParts(match: MatchResult, joinM = 30): Position[][] {
  const parts: Position[][] = [];
  let current: Position[] = [];
  for (const e of match.edges) {
    const piece = match.shape.slice(e.beginShapeIndex, e.endShapeIndex + 1);
    if (piece.length < 2) continue;
    const last = current[current.length - 1];
    if (last && distanceM(last, piece[0] as Position) < joinM) current.push(...piece.slice(1));
    else {
      if (current.length >= 2) parts.push(current);
      current = [...piece];
    }
  }
  if (current.length >= 2) parts.push(current);
  return parts.length ? parts : [match.shape];
}

export const isRamp = (e: MatchedEdge) => e.use === "ramp" || e.use === "turn_channel";

/**
 * Whether a closure on `edges` is one of a slip road (`TrafficEvent.rampOnly`): more than half of
 * its length. Few feeds say so, and a line drawn for a ramp may begin on the road it leaves.
 */
export function mostlyRamps(edges: readonly MatchedEdge[]): boolean {
  let ramps = 0;
  let total = 0;
  for (const e of edges) {
    total += e.lengthM;
    if (isRamp(e)) ramps += e.lengthM;
  }
  return ramps > total / 2;
}

/** The stretches of `edges` (some of the match's), as `TrafficEvent.closedRoads` has them. */
export function closedRoadsOf(match: MatchResult, edges: readonly MatchedEdge[]): string[] {
  const drawn = edges.filter((e) => e.endShapeIndex > e.beginShapeIndex);
  if (!drawn.length) return [];
  // (half a metre: far less than two roads are apart, and half the points)
  return connectedParts({ ...match, edges: drawn }).map((part) =>
    encodePolyline(simplifyLine(part, 0.5), 6),
  );
}

/** A flow segment per connected piece (`id~1`, `id~2` … when there are several). */
export function splitFlow<T extends { id: string; geometry: { coordinates: Position[] } }>(
  segment: T,
  parts: Position[][],
): T[] {
  const kept = parts.filter((p) => lineLengthM(p) >= 20);
  if (kept.length <= 1)
    return [
      { ...segment, geometry: { ...segment.geometry, coordinates: kept[0] ?? parts[0] ?? [] } },
    ];
  return kept.map((coordinates, k) => ({
    ...segment,
    id: `${segment.id}~${k + 1}`,
    geometry: { ...segment.geometry, coordinates },
  }));
}
