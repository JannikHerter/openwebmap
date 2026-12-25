import { distanceLonLatM } from "@openwebmap/shared/geo";

/**
 * Which station's tide a place may show.
 *
 * The nearest one can be an hour off: across an island (Westerland and Munkmarsch on Sylt: 6 km,
 * two hours), up an estuary, behind a barrier (Roompotsluis: 600 m, one hour). The predictions
 * themselves say where: they show how far the tide shifts from each station to its neighbours. If it
 * shifted evenly in between, how far from the station would it be `MAX_SHIFT_MIN` off? That is the
 * station's reach. Where the stations around differ much, it is a few hundred metres, along an
 * open coast kilometres. docs/data-sources/tides.md has the proof.
 */

/** A high (true) or a low: when (ms), and how high (cm above the datum, null: not known). */
export type TideMoment = [at: number, high: boolean, cm: number | null];

export interface TideStation {
  id: string;
  name: string;
  lon: number;
  lat: number;
  /** In time order; none: its publisher had predictions for it before and has none now. */
  events: TideMoment[];
  /** Its reach when it was last compared (`withReach`). */
  reachM?: number | undefined;
}

/** Shown only as far as the time is expected to be this close. */
export const MAX_SHIFT_MIN = 15;
/** Never from further away, however alike the stations are. */
export const MAX_REACH_M = 10_000;
/** … and without a neighbour to compare with. */
export const LONE_REACH_M = 5_000;
/** Stations this close are compared. */
const NEIGHBOUR_M = 30_000;
/** A step between two sides of a lock isn't a slope of 100 minutes per kilometre. */
const MIN_STEP_M = 3_000;
/**
 * Less than this between high and low: near the points in the sea without a tide, where two models
 * of one publisher are two hours apart (Arklow), and where the wind moves the water more.
 */
export const MIN_RANGE_CM = 100;
/** Highs (and lows) needed on both sides to compare. */
const MIN_PAIRS = 3;
/** Enough to compare, half a cycle of spring and neap tides. */
const COMPARED = 16;
const MINUTE = 60_000;
/** Half the time between a high and a low: events further apart aren't the same one. */
const SAME_EVENT_MS = 3 * 60 * MINUTE;

const median = (values: number[]): number | undefined =>
  values.length ? values.sort((a, b) => a - b)[values.length >> 1] : undefined;

/** The usual difference between a high and the low next to it, in cm. */
export function rangeOf(events: readonly TideMoment[]): number | undefined {
  const ranges: number[] = [];
  for (let i = 1; i < events.length; i++) {
    const [, high, h] = events[i] as TideMoment;
    const [, before, b] = events[i - 1] as TideMoment;
    if (high !== before && h !== null && b !== null) ranges.push(Math.abs(h - b));
  }
  return median(ranges);
}

/**
 * How many minutes the tide at `b` is off `a`'s, early or late: the middle one of the highs' and
 * of the lows', whichever is more. Undefined: too few in common to say.
 */
export function shiftMin(a: TideStation, b: TideStation): number | undefined {
  const [first, last] = [b.events[0]?.[0] ?? 0, b.events.at(-1)?.[0] ?? 0];
  let worst: number | undefined;
  for (const high of [true, false]) {
    const theirs = b.events.filter((e) => e[1] === high).map((e) => e[0]);
    // (both ends of the shorter prediction)
    const ours = a.events.filter((e) => e[1] === high && e[0] >= first && e[0] <= last);
    if (theirs.length < MIN_PAIRS || ours.length < MIN_PAIRS) continue;
    const off = median(
      ours
        .slice(0, COMPARED)
        .map(([t]) => Math.min(SAME_EVENT_MS, ...theirs.map((u) => Math.abs(u - t)))),
    );
    if (off !== undefined) worst = Math.max(worst ?? 0, off / MINUTE);
  }
  return worst;
}

/** A station and how far from it its tide may be shown, in metres. 0: it has none worth showing. */
export type Reaching<S extends TideStation> = Omit<S, "reachM"> & { reachM: number };

export function withReach<S extends TideStation>(
  stations: readonly S[],
  maxShiftMin = MAX_SHIFT_MIN,
): Reaching<S>[] {
  return stations.map((s) => {
    if ((rangeOf(s.events) ?? 0) < MIN_RANGE_CM) return { ...s, reachM: 0 };
    let steepest: number | undefined;
    // a neighbour that can't be compared now may be the one that kept the reach short
    let most = MAX_REACH_M;
    for (const o of stations) {
      if (o === s) continue;
      const apart = distanceLonLatM(s.lon, s.lat, o.lon, o.lat);
      if (apart > NEIGHBOUR_M) continue;
      const shift = shiftMin(s, o);
      if (shift === undefined) {
        most = Math.min(most, s.reachM ?? LONE_REACH_M);
        continue;
      }
      steepest = Math.max(steepest ?? 0, shift / Math.max(apart, MIN_STEP_M));
    }
    const reachM = steepest === undefined ? LONE_REACH_M : maxShiftMin / steepest;
    return { ...s, reachM: Math.min(most, reachM) };
  });
}

/** The nearest station if its tide reaches here. Never the second nearest: that one says less. */
export function stationFor<S extends TideStation>(
  stations: ReadonlyArray<Reaching<S>>,
  lon: number,
  lat: number,
): { station: Reaching<S>; distanceM: number } | undefined {
  let best: { station: Reaching<S>; distanceM: number } | undefined;
  for (const station of stations) {
    const distanceM = distanceLonLatM(lon, lat, station.lon, station.lat);
    if (!best || distanceM < best.distanceM) best = { station, distanceM };
  }
  return best && best.distanceM <= best.station.reachM ? best : undefined;
}
