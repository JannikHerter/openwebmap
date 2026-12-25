import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import type {
  MotisItinerary,
  MotisLeg,
  MotisNotice,
  MotisPlace,
  TransitItinerary,
  TransitLeg,
  TransitNotice,
  TransitStop,
} from "./motis.ts";
import { parseItinerary } from "./motis.ts";

/*
 * A connection to keep (connections.ts), in the words of the transit service's answers, and back.
 * Not kept: the ways on after a missed change and how full a train is, which are of that hour.
 * Android: core/api/Keep.kt.
 */

const MODES = {
  walk: "WALK",
  bike: "BIKE",
  car: "CAR",
  rental: "RENTAL",
  transit: "OTHER",
} as const;
/** Good enough to see where it goes; a ride across Germany is then some 100 points. */
const LINE_M = 50;

const iso = (ms: number) => new Date(ms).toISOString();

const noticesOf = (notices: TransitNotice[] = []): MotisNotice[] =>
  notices.map(({ from, until, ...rest }) => ({
    ...rest,
    ...(from !== undefined ? { from: iso(from) } : {}),
    ...(until !== undefined ? { until: iso(until) } : {}),
  }));

const placeOf = (s: TransitStop): MotisPlace => ({
  name: s.name,
  lon: s.lngLat[0],
  lat: s.lngLat[1],
  ...(s.stopId ? { stopId: s.stopId } : {}),
  ...(s.parentId ? { parentId: s.parentId } : {}),
  ...(s.time !== undefined ? { departure: iso(s.time) } : {}),
  // (which one it was planned for isn't known any more)
  ...(s.track ? { track: s.track, ...(s.trackChanged ? { scheduledTrack: "–" } : {}) } : {}),
  ...(s.cancelled ? { cancelled: true } : {}),
  ...(s.notices?.length ? { notices: noticesOf(s.notices) } : {}),
});

const legOf = (l: TransitLeg): MotisLeg & { gone?: true } => ({
  mode: l.mode ?? MODES[l.kind],
  from: placeOf(l.from),
  to: placeOf(l.to),
  duration: l.durationS,
  startTime: iso(l.start),
  endTime: iso(l.end),
  scheduledStartTime: iso(l.run?.start ?? l.start),
  scheduledEndTime: iso(l.run?.end ?? l.end),
  realTime: l.realTime,
  legGeometry: {
    points: encodePolyline(simplifyLine(l.shape, LINE_M), 5),
    precision: 5,
    length: 0,
  },
  notices: noticesOf(l.notices),
  ...(l.distanceM !== undefined ? { distance: l.distanceM } : {}),
  ...(l.stayOn ? { interlineWithPreviousLeg: true } : {}),
  ...(l.run ? { tripId: l.run.id } : {}),
  ...(l.run?.number ? { tripShortName: l.run.number } : {}),
  ...(l.line ? { displayName: l.line } : {}),
  ...(l.headsign ? { headsign: l.headsign } : {}),
  ...(l.agency ? { agencyName: l.agency } : {}),
  ...(l.color ? { routeColor: l.color } : {}),
  ...(l.textColor ? { routeTextColor: l.textColor } : {}),
  ...(l.cancelled ? { cancelled: true } : {}),
  ...(l.gone ? { gone: true } : {}),
  ...(l.steps ? { steps: true } : {}),
  ...(l.stepsUnchecked ? { stepsUnchecked: true } : {}),
  ...(l.nearbyExit ? { nearbyExit: l.nearbyExit } : {}),
  ...(l.intermediateStops.length ? { intermediateStops: l.intermediateStops.map(placeOf) } : {}),
  ...(l.rental
    ? {
        rental: {
          systemName: l.rental.system,
          ...(l.rental.formFactor ? { formFactor: l.rental.formFactor } : {}),
          ...(l.rental.station ? { fromStationName: l.rental.station } : {}),
          ...(l.rental.returnStation ? { toStationName: l.rental.returnStation } : {}),
          ...(l.rental.electric ? { propulsionType: "ELECTRIC" } : {}),
          ...(l.rental.url ? { url: l.rental.url } : {}),
        },
      }
    : {}),
});

export const kept = (trip: TransitItinerary): MotisItinerary => ({
  duration: trip.durationS,
  startTime: iso(trip.start),
  endTime: iso(trip.end),
  transfers: trip.transfers,
  legs: trip.legs.map(legOf),
});

/** Its trains have the ids of the timetable of then: whether they are still theirs is to be checked. */
export function unkept(it: MotisItinerary): TransitItinerary {
  const trip = parseItinerary(it);
  const gone = new Set(it.legs.flatMap((l) => ("gone" in l && l.tripId ? [l.tripId] : [])));
  return {
    ...trip,
    legs: trip.legs.map((l) =>
      l.run
        ? { ...l, run: { ...l.run, old: true }, ...(gone.has(l.run.id) ? { gone: true } : {}) }
        : l,
    ),
  };
}

/** `connectionKey` of a connection on the screen. */
export const keyOf = (trip: TransitItinerary): string =>
  [trip.start, ...trip.legs.map((l) => l.run?.id ?? "")].join("|");
