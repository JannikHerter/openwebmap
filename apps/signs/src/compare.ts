import type { Position } from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { type SpeedSign, speedSign } from "./limits.ts";
import type { PlacedSign } from "./place.ts";
import type { FindRoads, Road } from "./roads.ts";

/** A sign whose place is known, from photos or from a register. */
export interface StandingSign {
  code: string;
  lngLat: Position;
  /** Where its face looks, in degrees clockwise from north: traffic it speaks to comes from there. */
  facing: number;
  /** The last day it is known to stand there, or the day it was put up (ISO). */
  lastSeen: string;
}

/** A road whose limit on the map is probably wrong, or missing, and the sign that says so. */
export interface Finding<S extends StandingSign = PlacedSign> {
  wayId: number;
  names: string[];
  /** What the map says; undefined = nothing. */
  mapKph?: number | "unlimited";
  signKph: number;
  zone: boolean;
  /** The road from beside the sign on. */
  line: Position[];
  sign: S;
}

/** Why a speed sign led to no finding. The counts say how much of the map was checked. */
export type Outcome =
  | "agrees"
  | "a road beside it agrees"
  | "its road ends there"
  | "unclear at a junction"
  | "finding"
  | "seen too rarely"
  | "too small for a road sign"
  | "too low for a public road"
  | "at roadworks"
  | "no road along it"
  | "not beside the road"
  | "seen from another road";

export interface Verdict<S extends StandingSign = PlacedSign> {
  outcome: Outcome;
  finding?: Finding<S>;
}

/** Photos of one sign: fewer, and a misread or a badly placed one gets through. */
const MIN_PHOTOS = 3;
/** Signs for car parks and barriers are smaller (the smallest French road sign is 45 cm). */
const MIN_SIZE_M = 0.42;
const ROAD_RADIUS_M = 16;
const CAMERA_RADIUS_M = 9;
/**
 * A sign speaks for the road after it, and may stand at a junction's near corner or some metres
 * before the place where the map's limit starts. So the road is looked for this far beyond it.
 */
const AHEAD_M = [3, 10, 18, 30, 45];
/** The road is known from the first of them, the others only show where its limit starts. */
const NEAR = 3;
/** Bends to either side: only to see whether the map has the limit there. */
const BENDS = [30, 45].flatMap((m) => [-35, 35].map((turn) => ({ m, turn })));
/** The finding names the road this many steps ahead: the way at the sign itself may end there. */
const NAMED = 4;
const MAX_PAST_END_M = 4;
const CAMERAS = 4;
/** Lower limits are for yards, car parks and works entrances. */
const MIN_KPH = 20;
const RAD = Math.PI / 180;

function ahead([lng, lat]: Position, heading: number, m: number): Position {
  const degrees = m / EARTH_RADIUS_M / RAD;
  return [
    lng + (degrees * Math.sin(heading * RAD)) / Math.cos(lat * RAD),
    lat + degrees * Math.cos(heading * RAD),
  ];
}

function sameRoad(a: Road, b: Road): boolean {
  return a.wayId === b.wayId || a.names.some((n) => b.names.includes(n));
}

/** Whether `b`, straight ahead of `a`, is the same road: nameless ones must at least touch. */
function goesOn(a: Road, b: Road): boolean {
  if (sameRoad(a, b)) return true;
  if (a.names.length || b.names.length) return false;
  return a.ends.some(([x, y]) => b.ends.some((e) => e[0] === x && e[1] === y));
}

/** Compares a speed sign placed from photos with the road it speaks to; undefined for other signs. */
export async function checkSign(sign: PlacedSign, find: FindRoads): Promise<Verdict | undefined> {
  const limit = speedSign(sign.code);
  if (!limit) return undefined;
  if (sign.photos < MIN_PHOTOS) return { outcome: "seen too rarely" };
  if (sign.sizeM < MIN_SIZE_M) return { outcome: "too small for a road sign" };
  if (sign.seen.some((s) => s.sighting.roadworks)) return { outcome: "at roadworks" };
  const cameras = sign.seen.slice(0, CAMERAS).map((c) => c.sighting.lngLat);
  return compareSign(sign, limit, cameras, find);
}

/** Compares a speed sign with the road it speaks to. `cameras`: where photos of it were taken. */
export async function compareSign<S extends StandingSign>(
  sign: S,
  limit: SpeedSign,
  cameras: Position[],
  find: FindRoads,
): Promise<Verdict<S>> {
  if (limit.kph < MIN_KPH) return { outcome: "too low for a public road" };
  // the traffic it speaks to drives against its face
  const heading = (sign.facing + 180) % 360;
  const roadsAt = (m: number, turn: number) => ({
    lngLat: ahead(sign.lngLat, heading + turn, m),
    heading: (heading + turn + 360) % 360,
    radiusM: ROAD_RADIUS_M,
  });
  const found = await find([
    ...AHEAD_M.map((m) => roadsAt(m, 0)),
    ...BENDS.map(({ m, turn }) => roadsAt(m, turn)),
    ...cameras.map((lngLat) => ({ lngLat, heading, radiusM: CAMERA_RADIUS_M })),
  ]);
  const cameraAt = AHEAD_M.length + BENDS.length;
  return judge(sign, limit, found.slice(0, cameraAt), found.slice(cameraAt));
}

export function judge<S extends StandingSign>(
  sign: S,
  limit: SpeedSign,
  roadsAhead: Road[][],
  roadsOfCameras: Road[][],
): Verdict<S> {
  const publicRoads = roadsAhead.map((r) => r.filter((road) => !road.minor));
  const nearest = publicRoads.map((r) => r[0]);
  const roads = nearest.slice(0, NEAR).filter((r) => r !== undefined);
  if (!roads.length) return { outcome: "no road along it" };
  if (nearest.some((r) => r?.limitKph === limit.kph)) return { outcome: "agrees" };
  if (((roads[1] ?? roads[0]) as Road).pastEndM > MAX_PAST_END_M) {
    return { outcome: "not beside the road" };
  }
  // at a fork, or with a road that runs along: it may be the other one's sign. (A small road without
  // a limit says nothing: of 199 findings judged by eye, leaving those out cost 6 right ones for 3
  // wrong ones. Many main roads have a path beside them.)
  if (roadsAhead.slice(0, NEAR).some((r) => r.some((other) => other.limitKph === limit.kph))) {
    return { outcome: "a road beside it agrees" };
  }
  // cameras that drove the way the sign speaks to were on its road, unless two run side by side
  const driven = roadsOfCameras.flatMap((r) => r.slice(0, 1));
  if (driven.length && !driven.some((d) => roads.some((r) => sameRoad(d, r)))) {
    return { outcome: "seen from another road" };
  }
  let road = roads[0] as Road;
  const line = [road.at];
  for (const next of publicRoads.slice(1, NAMED)) {
    if (!next.length) continue;
    const on = next.find((r) => goesOn(road, r));
    if (!on) return { outcome: "unclear at a junction" };
    road = on;
    line.push(on.at);
  }
  // a sign right before a junction, where its road ends, speaks for whatever comes after
  // (one that ends a little further on is found by its end and stays: leaving those out too cost
  // 3 right ones of 241 judged by eye, and no wrong one)
  if (!publicRoads.slice(NAMED - 1).some((r) => r.some((on) => goesOn(road, on)))) {
    return { outcome: "its road ends there" };
  }
  return {
    outcome: "finding",
    finding: {
      wayId: road.wayId,
      names: road.names,
      ...(road.limitKph ? { mapKph: road.limitKph } : {}),
      signKph: limit.kph,
      zone: limit.zone,
      line,
      sign,
    },
  };
}
