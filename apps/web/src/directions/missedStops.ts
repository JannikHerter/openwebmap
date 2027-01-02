import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { MISSED_STOP_M } from "./trace.ts";
import type { Route } from "./valhalla.ts";

// RouteLayer needs the stop checks on the first map. Keep lane guidance and speed
// limits in routeDetails.ts so they load with directions and navigation.
/** A stop the route doesn't get to: its position in the trip (0: the start) and what is left. */
export interface MissedStop {
  index: number;
  meters: number;
  /** From where the route reaches it to the stop itself, in a straight line. */
  line: [LngLat, LngLat];
}

/**
 * The stops the route misses by `MISSED_STOP_M` or more, the worst first. The router takes the
 * nearest way the trip may use, which can be far away: a hike limited to T1 turns round 2 km
 * below the Zugspitzplatt, a drive ends at the edge of a forest. `stops` are the trip's points
 * (start first, destination last); a null one isn't checked.
 */
export function missedStops(
  route: Pick<Route, "shape" | "maneuvers">,
  stops: Array<LngLat | null>,
): MissedStop[] {
  const reached: Array<[number, LngLat | undefined]> = [
    [0, route.shape[0]],
    ...route.maneuvers.flatMap(
      (m): Array<[number, LngLat | undefined]> =>
        m.stop === undefined ? [] : [[m.stop, route.shape[m.beginShapeIndex]]],
    ),
    [stops.length - 1, route.shape.at(-1)],
  ];
  return reached
    .flatMap(([index, at]): MissedStop[] => {
      const stop = stops[index];
      if (!stop || !at) return [];
      const meters = distanceM(at, stop);
      return meters >= MISSED_STOP_M ? [{ index, meters, line: [at, stop] }] : [];
    })
    .sort((a, b) => b.meters - a.meters);
}

/**
 * The trip's points for `missedStops`. A round trip's are points on a circle: any way near
 * them will do.
 */
export function stopsToReach(waypoints: Array<Place | null>): Array<LngLat | null> {
  const roundTripPoint = t("roundTripPoint");
  return waypoints.flatMap((w) =>
    w ? [w.isPin && w.name === roundTripPoint ? null : w.lngLat] : [],
  );
}
