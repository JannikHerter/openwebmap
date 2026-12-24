import type { LngLat, Snap } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";

/** Within this of a stop counts as having reached it (owm-core's nav/mod.rs has the same). */
export const STOP_REACHED_M = 40;

export interface TraveledLine {
  prefix: LngLat[] | undefined;
  end: LngLat[];
}

const TRAVELED_STEP = 128;

/** From the start of this shape to the snapped position. As on Android, the two map
 * sources share the vertex at the split. Reuse the prefix so only the short end needs
 * retiling on most fixes. Pass the previous line only for the same shape. */
export function traveledLine(
  shape: LngLat[],
  snap: Pick<Snap, "index" | "point">,
  previous?: TraveledLine,
): TraveledLine {
  let prefix = previous?.prefix;
  let split = prefix ? prefix.length - 1 : 0;
  if (!previous || snap.index < split || snap.index >= split + 2 * TRAVELED_STEP) {
    // Leave room on both sides so GPS jitter across the boundary doesn't move it back.
    split = Math.max(0, snap.index - TRAVELED_STEP);
    prefix = split ? shape.slice(0, split + 1) : undefined;
  }
  return { prefix, end: [...shape.slice(split, snap.index + 1), snap.point] };
}

/** The trip from here when `reached` of its stops are behind: those still ahead and the destination. */
export function tripFrom(
  here: Place,
  waypoints: Array<Place | null>,
  reached: number,
): Array<Place | null> {
  if (waypoints.length < 2) return [here, waypoints[waypoints.length - 1] ?? null];
  return [here, ...waypoints.slice(1, -1).slice(reached), waypoints[waypoints.length - 1] ?? null];
}
