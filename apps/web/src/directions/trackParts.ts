import type { ValhallaTrip } from "./valhalla.ts";

/** Valhalla's limit for matching a track to the roads (service_limits.trace). */
export const MAX_TRACK_M = 195_000;
/** At most this many junctions in one trip (a long day's ride). */
export const MAX_JUNCTIONS = 40;

/** Both a matched track and a trip by junction numbers can have several parts. */
export function joinTrips(trips: ValhallaTrip[]): ValhallaTrip {
  return {
    legs: trips.flatMap((t) => t.legs),
    summary: {
      length: trips.reduce((n, t) => n + t.summary.length, 0),
      time: trips.reduce((n, t) => n + t.summary.time, 0),
      has_toll: trips.some((t) => t.summary.has_toll),
      has_highway: trips.some((t) => t.summary.has_highway),
      has_ferry: trips.some((t) => t.summary.has_ferry),
    },
  };
}
