/*
 * Hikes by public transport (GLOSSARY.md: Stage; #179): Stages of waymarked hiking routes a
 * trip from home reaches, or the Stages of one route picked on the map, from the transit
 * service (apps/transit/src/hikes.ts). Choosing one makes it the Tour of an Outing by public
 * transport: from its first stop along the route to its last (the route as a track to follow).
 * Kotlin port: core/outing/Hikes.kt.
 */
import { decodePolyline } from "@openwebmap/shared/polyline";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import type { Place } from "../search/photon.ts";
import type { FollowedTrack } from "../state.tsx";

export interface StageEnd {
  stopId: string;
  name: string;
  lat: number;
  lon: number;
  /** From home to this stop by public transport (s); discovery only. */
  travelS?: number;
}

export interface Stage {
  route: { id: string; name: string; ref?: string; network?: string };
  from: StageEnd;
  to: StageEnd;
  lengthM: number;
  /** Metres up and down; both missing when the service had no heights (then `hikeS` is flat). */
  ascentM?: number;
  descentM?: number;
  /** DIN 33466 on the route (s), the walks from and to the stops not included. */
  hikeS: number;
  /** The route between the two stops, encoded polyline precision 5. */
  shape: string;
}

/** How long a Stage may take (DIN, s): the choices offered, the middle one first. */
export const STAGE_LENGTHS = [
  { min: 2 * 3600, max: 4 * 3600 },
  { min: 3 * 3600, max: 6 * 3600 },
  { min: 5 * 3600, max: 8 * 3600 },
] as const;
/** How long the trip there takes (s), discovery only: the nearer bands out of town. */
export const TRAVEL_TIMES = [
  { min: 0, max: 3600 },
  { min: 3600, max: 2 * 3600 },
  { min: 2 * 3600, max: 3 * 3600 },
] as const;

export interface HikesQuery {
  /** Discovery: from here, leaving at `time`, the start `minTravelS`–`travelS` away. */
  home?: LngLat;
  time?: number;
  travelS?: number;
  minTravelS?: number;
  /** One route's Stages around a point on it. */
  route?: string;
  at?: LngLat;
  minS: number;
  maxS: number;
}

export function hikesUrl(q: HikesQuery): string {
  const p = new URLSearchParams({ min: String(q.minS), max: String(q.maxS) });
  const at = q.route ? q.at : q.home;
  if (at) {
    p.set("lat", at[1].toFixed(6));
    p.set("lon", at[0].toFixed(6));
  }
  if (q.route) {
    p.set("id", q.route);
    return `/api/transit/v1/hikes/route?${p}`;
  }
  if (q.time !== undefined) p.set("time", String(q.time));
  if (q.travelS !== undefined) p.set("travel", String(q.travelS));
  if (q.minTravelS) p.set("mintravel", String(q.minTravelS));
  return `/api/transit/v1/hikes?${p}`;
}

export class HikesError extends Error {
  /** The service has no hiking routes (503). */
  readonly unavailable: boolean;
  /** The service doesn't know the route (404): shorter than a Stage, or newer than its data. */
  readonly unknownRoute: boolean;
  constructor(status: number) {
    super(`hikes ${status}`);
    this.unavailable = status === 503;
    this.unknownRoute = status === 404;
  }
}

export async function fetchHikes(q: HikesQuery, signal?: AbortSignal): Promise<Stage[]> {
  const res = await fetch(hikesUrl(q), { signal: withTimeout(signal, 30_000) });
  if (!res.ok) throw new HikesError(res.status);
  const data = (await res.json()) as { stages?: Stage[] };
  return Array.isArray(data.stages) ? data.stages : [];
}

/** The Stage's line, [lon, lat]. */
export const stageLine = (stage: Stage): LngLat[] =>
  decodePolyline(stage.shape, 5).map(([lon, lat]) => [lon, lat] as LngLat);

const stopPlace = (end: StageEnd): Place => ({
  id: `stop:${end.stopId}`,
  name: end.name,
  lngLat: [end.lon, end.lat],
});

/**
 * The trip a Stage becomes: from its first stop to its last, along the route (a track: the
 * stops to and from the route are walked as the router finds).
 */
export function stageTrip(stage: Stage): { waypoints: Place[]; track: FollowedTrack } {
  const from = stopPlace(stage.from);
  const to = stopPlace(stage.to);
  return {
    waypoints: [from, to],
    track: { points: [from.lngLat, ...stageLine(stage), to.lngLat], stageName: stage.route.name },
  };
}
