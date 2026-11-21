import type { LngLat } from "../lib/geo.ts";

/** Roads wind: a route through points on a circle is about this much longer than the circle. */
const ROAD_FACTOR = 1.3;
const EARTH_M_PER_DEG = 111_320;

/**
 * Three stops on a circle that passes through the start, for a loop of about `distanceM`.
 * `bearing` is the direction the loop leans towards; a different one gives another loop.
 */
export function roundTripPoints(start: LngLat, distanceM: number, bearing: number): LngLat[] {
  const radius = distanceM / (2 * Math.PI * ROAD_FACTOR);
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
