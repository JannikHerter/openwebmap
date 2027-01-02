import type { StreetMode } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";

const EARTH_M_PER_DEG = 111_320;

/**
 * Three stops on a circle that passes through the start, for a loop of about `distanceM`.
 * `bearing` is the direction the loop leans towards; a different one gives another loop.
 */
export function roundTripPoints(
  start: LngLat,
  distanceM: number,
  bearing: number,
  mode: StreetMode,
): LngLat[] {
  // Allow for detours between stops. With the walking and cycling factor, drives from
  // city centres ran about 20% long at 25–50 km and 10% long at 100–200 km.
  const roadFactor = mode !== "auto" ? 1.3 : distanceM <= 50_000 ? 1.6 : 1.4;
  const radius = distanceM / (2 * Math.PI * roadFactor);
  const lonScale = EARTH_M_PER_DEG * Math.cos((start[1] * Math.PI) / 180);
  const offset = (metres: number, degrees: number, from: LngLat): LngLat => {
    const a = (degrees * Math.PI) / 180;
    return [
      from[0] + (Math.sin(a) * metres) / lonScale,
      from[1] + (Math.cos(a) * metres) / EARTH_M_PER_DEG,
    ];
  };
  const centre = offset(radius, bearing, start);
  // seen from the centre the start lies at bearing + 180: go round in quarter steps from there
  return [90, 180, 270].map((step) => offset(radius, bearing + 180 + step, centre));
}

/** True for a round trip: back at the start, with stops in between. */
export function isLoop(waypoints: Array<Place | null>): boolean {
  const first = waypoints[0];
  const last = waypoints[waypoints.length - 1];
  return (
    waypoints.length >= 4 &&
    !!first &&
    !!last &&
    first.lngLat[0] === last.lngLat[0] &&
    first.lngLat[1] === last.lngLat[1]
  );
}
