import type { Position } from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { decodePolyline } from "@openwebmap/shared/polyline";

/** A road near a point, in one direction of travel, as our router knows it. */
export interface Road {
  wayId: number;
  names: string[];
  /** The limit the map has; "unlimited" = tagged as without a limit, undefined = nothing tagged. */
  limitKph?: number | "unlimited";
  distanceM: number;
  /** A service road, a drive or a track: the sign may be its own, but no finding is about one. */
  minor?: true;
  /** The spot on the road next to the point, and the ends of this piece of it. */
  at: Position;
  ends: Position[];
  /** How far the point lies beyond the road's end, along the direction asked for. */
  pastEndM: number;
}

export interface RoadQuery {
  lngLat: Position;
  /** Only roads that run this way (degrees clockwise from north), give or take `HEADING_TOLERANCE`. */
  heading: number;
  radiusM: number;
}

/** The roads for cars near each point, the nearest first. */
export type FindRoads = (queries: RoadQuery[]) => Promise<Road[][]>;

const HEADING_TOLERANCE = 35;
const RAD = Math.PI / 180;

interface LocateAnswer {
  edges?: Array<{
    distance?: number;
    heading?: number;
    correlated_lat?: number;
    correlated_lon?: number;
    edge?: { access?: { car?: boolean }; classification?: { use?: string } };
    edge_info?: {
      way_id?: number;
      names?: string[];
      speed_limit?: number | "unlimited";
      shape?: string;
    };
  }> | null;
}

/** All others are `minor`: their signs are often private, and OSM rarely has limits there. */
const PUBLIC_USE = new Set(["road", "ramp", "turn_channel", "living_street"]);

export function parseLocate(query: RoadQuery, answer: LocateAnswer): Road[] {
  const roads: Road[] = [];
  for (const e of answer.edges ?? []) {
    const wayId = e.edge_info?.way_id;
    if (!wayId || typeof e.distance !== "number" || typeof e.heading !== "number") continue;
    if (!e.edge?.access?.car) continue;
    // Valhalla prefers the heading, it doesn't insist on it
    const turn = Math.abs(((e.heading - query.heading + 540) % 360) - 180);
    if (turn > HEADING_TOLERANCE || e.distance > query.radiusM) continue;
    const limit = e.edge_info?.speed_limit;
    const at: Position = [e.correlated_lon ?? query.lngLat[0], e.correlated_lat ?? query.lngLat[1]];
    const shape = decodePolyline(e.edge_info?.shape ?? "", 6);
    const north = (at[1] - query.lngLat[1]) * RAD * EARTH_RADIUS_M;
    const east = (at[0] - query.lngLat[0]) * RAD * EARTH_RADIUS_M * Math.cos(query.lngLat[1] * RAD);
    const along = east * Math.sin(e.heading * RAD) + north * Math.cos(e.heading * RAD);
    roads.push({
      wayId,
      names: e.edge_info?.names ?? [],
      ...(limit === "unlimited" || (typeof limit === "number" && limit > 0)
        ? { limitKph: limit }
        : {}),
      distanceM: e.distance,
      ...(PUBLIC_USE.has(e.edge.classification?.use ?? "") ? {} : { minor: true as const }),
      at,
      ends: [shape[0], shape.at(-1)].filter((p) => p !== undefined),
      pastEndM: Math.abs(along),
    });
  }
  return roads.sort((a, b) => a.distanceM - b.distanceM);
}

/** Roads from Valhalla's `/locate`. */
export function valhallaRoads(baseUrl: string): FindRoads {
  return async (queries) => {
    const res = await fetch(`${baseUrl}/locate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        costing: "auto",
        verbose: true,
        locations: queries.map((q) => ({
          lat: q.lngLat[1],
          lon: q.lngLat[0],
          heading: Math.round((q.heading + 360) % 360),
          heading_tolerance: HEADING_TOLERANCE,
          radius: q.radiusM,
          node_snap_tolerance: 0,
        })),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Valhalla locate ${res.status}`);
    const answers = (await res.json()) as LocateAnswer[];
    return queries.map((q, i) => parseLocate(q, answers[i] ?? {}));
  };
}
