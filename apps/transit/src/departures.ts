import { distanceM } from "./geo.ts";

/** Fields of a MOTIS stop time used to recognise two listings of one train. */
export interface StopTime {
  mode: string;
  routeShortName?: string;
  tripShortName?: string;
  tripFrom?: { stopId?: string };
  tripTo?: { stopId?: string; lat?: number; lon?: number };
  place: {
    parentId?: string;
    stopId?: string;
    lat?: number;
    lon?: number;
    track?: string;
    scheduledTrack?: string;
    scheduledArrival?: string;
    scheduledDeparture?: string;
    cancelled?: boolean;
    alerts?: unknown[];
  };
  realTime: boolean;
  cancelled?: boolean;
  tripCancelled?: boolean;
  alerts?: unknown[];
}

// DELFI's station id precedes the platform suffix. Some stop ids also end in _G.
function station(id?: string): string | undefined {
  return id?.match(/^(de_de:\d+:\d+)(?::|_G$|$)/)?.[1];
}

function trainCall(s: StopTime): string | undefined {
  if (
    s.mode !== "REGIONAL_RAIL" ||
    !s.routeShortName ||
    !/^0*[1-9]\d*$/.test(s.tripShortName ?? "")
  )
    return;
  const from = station(s.tripFrom?.stopId);
  const to = station(s.tripTo?.stopId);
  const p = s.place;
  const stop = p.parentId || p.stopId;
  if (!from || !to || !stop || !p.scheduledTrack || !p.scheduledArrival || !p.scheduledDeparture)
    return;
  return JSON.stringify([
    s.routeShortName,
    s.tripShortName,
    from,
    to,
    stop,
    p.scheduledTrack,
    p.scheduledArrival,
    p.scheduledDeparture,
  ]);
}

/**
 * DELFI can list one regional train under different trip ids and headsigns. Drop only
 * timetable copies. Keep updates where MOTIS put them (a delayed train may be much later)
 * and never choose between conflicting live reports.
 */
function oncePerFeed(rows: StopTime[]): StopTime[] {
  const seen = new Map<string, StopTime>();
  const skip = new Set<StopTime>();
  for (const row of rows) {
    const key = trainCall(row);
    if (!key) continue;
    const previous = seen.get(key);
    if (!previous) seen.set(key, row);
    else if (!updated(row)) skip.add(row);
    else {
      if (!updated(previous)) skip.add(previous);
      seen.set(key, row);
    }
  }
  return rows.filter((s) => !skip.has(s));
}

const REGIONAL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"]);
const LONG_DISTANCE = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
/** Two files' clocks for one train differ by this at most (224 pairs at 12 stations: 0 or 1 min). */
const SAME_TRAIN_MS = 60_000;
/** Two files' positions of one station: up to 350 m apart (Basel SBB, Paris Est). */
const SAME_STATION_M = 500;
/** Last stops this near each other are one station. */
const SAME_END_M = 1000;

interface Listing {
  row: StopTime;
  /** The timetable file it is from: MOTIS puts the feed's id before the stop's. */
  feed: string;
  train: string;
  leaves: number;
  at: { lat: number; lon: number };
}

function listing(row: StopTime): Listing | undefined {
  // "009561" in DELFI's file, "9561" in SNCF's
  const number = row.tripShortName?.match(/(?:^|\D)0*([1-9]\d*)$/)?.[1];
  const far = LONG_DISTANCE.has(row.mode);
  // a regional train's number has more digits: "3" is a line's
  if (!number || !(far || (REGIONAL.has(row.mode) && number.length > 2))) return;
  const p = row.place;
  const feed = p.stopId?.match(/^([^_]+)_/)?.[1];
  if (!feed || !p.scheduledDeparture || p.lat === undefined || p.lon === undefined) return;
  return {
    row,
    feed,
    train: `${far ? "far" : "regional"} ${number}`,
    leaves: Date.parse(p.scheduledDeparture),
    at: { lat: p.lat, lon: p.lon },
  };
}

/** How far away the train's last stop is. */
function reach({ row, at }: Listing): number {
  const { lat, lon } = row.tripTo ?? {};
  return lat === undefined || lon === undefined ? 0 : distanceM(at, { lat, lon });
}

/**
 * A train across a border is in the files of both countries, often only as far as the border in
 * one of them ("ICE 76 to Basel Bad Bf" and "to Hamburg"): MOTIS can't tell that they are one.
 * Two files' trains with the same number that leave the same station at the same time are. Kept
 * is the listing that goes further, else the one from the file with most of this board's trains
 * (the country's own, with the line names people know there). As above, no live report is dropped.
 */
function oncePerTrain(rows: StopTime[]): StopTime[] {
  const trains = new Map<string, Listing[][]>();
  const size = new Map<string, number>();
  for (const row of rows) {
    const l = listing(row);
    if (!l) continue;
    size.set(l.feed, (size.get(l.feed) ?? 0) + 1);
    const known = trains.get(l.train) ?? [];
    trains.set(l.train, known);
    const same = known.find((group) =>
      group.every(
        (o) =>
          o.feed !== l.feed &&
          Math.abs(o.leaves - l.leaves) <= SAME_TRAIN_MS &&
          distanceM(o.at, l.at) <= SAME_STATION_M,
      ),
    );
    if (same) same.push(l);
    else known.push([l]);
  }
  const replaced = new Map<StopTime, StopTime | undefined>();
  for (const group of [...trains.values()].flat()) {
    if (group.length < 2) continue;
    const live = group.filter((l) => updated(l.row));
    const best = (live.length ? live : group).reduce((a, b) => {
      const further = reach(b) - reach(a);
      if (Math.abs(further) > SAME_END_M) return further > 0 ? b : a;
      return (size.get(b.feed) ?? 0) > (size.get(a.feed) ?? 0) ? b : a;
    });
    for (const l of group) if (l !== best && !live.includes(l)) replaced.set(l.row, undefined);
    // only one of the files may have the platform
    const track = group.map((l) => l.row.place.scheduledTrack).find(Boolean);
    const p = best.row.place;
    if (track && !p.track && !p.scheduledTrack)
      replaced.set(best.row, { ...best.row, place: { ...p, track, scheduledTrack: track } });
  }
  return rows.flatMap((row) => (replaced.has(row) ? (replaced.get(row) ?? []) : row));
}

/** A departure board as people expect it: each train once. */
export function departures(rows: StopTime[]): StopTime[] {
  return oncePerTrain(oncePerFeed(rows));
}

function updated(s: StopTime): boolean {
  return !!(
    s.realTime ||
    s.cancelled ||
    s.tripCancelled ||
    s.place.cancelled ||
    s.alerts?.length ||
    s.place.alerts?.length
  );
}
