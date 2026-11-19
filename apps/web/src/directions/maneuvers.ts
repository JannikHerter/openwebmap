/** Icon for a Valhalla maneuver type (see Valhalla's TripLeg.Maneuver.Type). */
export function maneuverIcon(type: number): string {
  switch (type) {
    case 1:
    case 2:
    case 3:
      return "depart";
    case 4:
    case 5:
    case 6:
      return "arrive";
    case 9:
    case 18:
    case 20:
    case 23:
      return "arrow-slight-right";
    case 10:
      return "arrow-right";
    case 11:
      return "arrow-sharp-right";
    case 12:
    case 13:
      return "arrow-uturn";
    case 14:
      return "arrow-sharp-left";
    case 15:
      return "arrow-left";
    case 16:
    case 19:
    case 21:
    case 24:
      return "arrow-slight-left";
    case 25:
    case 37:
    case 38:
      return "merge";
    case 26:
    case 27:
      return "roundabout";
    case 28:
    case 29:
      return "ferry";
    default:
      return "arrow-straight";
  }
}

export function isArrival(type: number): boolean {
  return type === 4 || type === 5 || type === 6;
}
