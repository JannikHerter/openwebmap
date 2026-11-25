import type { Position } from "@openwebmap/shared";
import { decodePolyline, haversineM, lineLengthM } from "./polyline.ts";

export interface MatchedEdge {
  /** Valhalla GraphId of the directed edge. */
  id: number;
  wayId: number;
  lengthM: number;
  /** Speed Valhalla assumes for this edge (with any live traffic already applied). */
  speedKph: number;
  speedLimitKph?: number;
  roadClass?: string;
  use?: string;
  beginShapeIndex: number;
  endShapeIndex: number;
}

export interface MatchResult {
  edges: MatchedEdge[];
  shape: Position[];
  lengthM: number;
}

export interface MatchOptions {
  /** Max distance (m) between an input point and the road. */
  searchRadiusM?: number;
  /** Max distance (m) between two input points before the trace is split. */
  breakageDistanceM?: number;
  costing?: "auto" | "bicycle" | "pedestrian";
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
}

interface TraceAttributesResponse {
  edges?: TraceAttributesEdge[];
  shape?: string;
  error?: string;
  error_code?: number;
}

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
    const body = {
      shape: coords.map(([lon, lat]) => ({ lat, lon })),
      costing: options.costing ?? "auto",
      shape_match: "map_snap",
      trace_options: {
        search_radius: options.searchRadiusM ?? 25,
        breakage_distance: options.breakageDistanceM ?? 6000,
        interpolation_distance: 10,
      },
      filters: {
        attributes: [
          "edge.id",
          "edge.way_id",
          "edge.length",
          "edge.speed",
          "edge.speed_limit",
          "edge.road_class",
          "edge.use",
          "edge.begin_shape_index",
          "edge.end_shape_index",
          "shape",
        ],
        action: "include",
      },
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

    const edges: MatchedEdge[] = [];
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
      });
    }
    return { edges, shape: decodePolyline(json.shape), lengthM };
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
    if (last && haversineM(last, piece[0] as Position) < joinM) current.push(...piece.slice(1));
    else {
      if (current.length >= 2) parts.push(current);
      current = [...piece];
    }
  }
  if (current.length >= 2) parts.push(current);
  return parts.length ? parts : [match.shape];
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
