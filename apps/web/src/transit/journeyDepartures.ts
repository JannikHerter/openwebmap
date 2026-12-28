import type { CountryAt } from "../lib/region.ts";
import { itineraryFare } from "./fares.ts";
import {
  REGIONAL_MODES,
  type TransitItinerary,
  type TransitLeg,
  type TransitStop,
} from "./motis.ts";

// Same as Android's TransitDepartures.kt. DELFI can omit the parent for a station
// (_G), platform (:1) or boarding point (:3:54). Other feeds' ids are opaque.
function station(stop: TransitStop) {
  const id = stop.parentId ?? stop.stopId;
  return id?.replace(/^(de_de:\d{5}:\d+)(?:_G|:\d+(?::\d+)?)$/, "$1");
}

function directRide(trip: TransitItinerary, countryAt?: CountryAt) {
  if (trip.cancelled || trip.transfers || trip.legs.some((l) => l.steps || l.stepsUnchecked))
    return;
  const rides = trip.legs.filter((l) => l.kind !== "walk");
  const ride = rides[0];
  if (
    rides.length !== 1 ||
    ride?.kind !== "transit" ||
    !ride.mode ||
    ride.mode === "OTHER" ||
    !REGIONAL_MODES.includes(ride.mode) ||
    !ride.line ||
    ride.stayOn ||
    ride.from.cancelled ||
    ride.to.cancelled
  )
    return;
  const from = station(ride.from);
  const to = station(ride.to);
  if (!from?.trim() || !to?.trim() || from === to) return;
  return {
    ride,
    key: JSON.stringify([
      from,
      to,
      ride.vehicle,
      ride.possibleOnCall,
      itineraryFare(trip, countryAt),
    ]),
  };
}

type Choice = { trip: TransitItinerary; index: number };
type Departure = Choice & { ride: TransitLeg };
export type Connection = Choice & { departures: Departure[] };

/** Only combine whole journeys in one plan. The rows are in the order of the list
 * (`transitOrder`) and carry their original indices, for the map and the selected journey
 * across pages. */
export function departureGroups(
  rows: [index: number, trip: TransitItinerary][],
  selected: number,
  deadline?: number,
  countryAt?: CountryAt,
): Connection[] {
  const results: Connection[] = [];
  const groups = new Map<string, Connection>();
  for (const [index, trip] of rows) {
    const direct = directRide(trip, countryAt);
    let group = direct && groups.get(direct.key);
    if (!group) {
      group = { trip, index, departures: [] };
      results.push(group);
      if (direct) groups.set(direct.key, group);
    }
    if (!direct) continue;
    group.departures.push({ trip, index, ride: direct.ride });
    // For an unselected "arrive by" result, leave as late as possible including both walks.
    if (
      index === selected ||
      (group.index !== selected &&
        deadline !== undefined &&
        trip.end <= deadline &&
        (group.trip.end > deadline || trip.start > group.trip.start))
    ) {
      group.trip = trip;
      group.index = index;
    }
  }
  for (const group of groups.values()) group.departures.sort((a, b) => a.ride.start - b.ride.start);
  return results;
}
