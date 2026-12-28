import type { Maneuver } from "./valhalla.ts";

/**
 * Icon for a Valhalla maneuver type (valhalla/proto/descriptors/directions.proto,
 * TripLeg.Maneuver.Type). Roundabouts are driven counter-clockwise, and clockwise where people
 * drive on the left.
 */
export function maneuverIcon({
  type,
  driveOnLeft,
}: Pick<Maneuver, "type" | "driveOnLeft">): string {
  switch (type) {
    case 1: // start
    case 2: // start right
    case 3: // start left
      return "depart";
    case 4: // destination
    case 5:
    case 6:
      return "arrive";
    case 9: // slight right
    case 18: // ramp right
    case 20: // exit right
      return "arrow-slight-right";
    case 10:
      return "arrow-right";
    case 11:
      return "arrow-sharp-right";
    case 12: // u-turn right
      return "uturn-right";
    case 13: // u-turn left
      return "uturn-left";
    case 14:
      return "arrow-sharp-left";
    case 15:
      return "arrow-left";
    case 16: // slight left
    case 19: // ramp left
    case 21: // exit left
      return "arrow-slight-left";
    case 23: // stay right (fork)
      return "keep-right";
    case 24: // stay left (fork)
      return "keep-left";
    case 25:
      return "merge";
    case 37:
      return "merge-right";
    case 38:
      return "merge-left";
    case 26: // roundabout enter
      return driveOnLeft ? "roundabout-enter-clockwise" : "roundabout-enter";
    case 27: // roundabout exit
      return driveOnLeft ? "roundabout-exit-clockwise" : "roundabout-exit";
    case 28: // ferry enter
    case 29: // ferry exit
      return "ferry";
    default: // continue, becomes, stay straight, ramp straight, ...
      return "arrow-straight";
  }
}

export function isArrival(type: number): boolean {
  return type === 4 || type === 5 || type === 6;
}
