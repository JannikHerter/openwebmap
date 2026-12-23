import { distanceM, type LatLon } from "./geo.ts";

/** Fields of a MOTIS stop time used to recognise two listings of one train. */
export interface StopTime {
  mode: string;
  headsign?: string;
  routeColor?: string;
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
/** Two files' positions of one station: up to 350 m apart (Basel SBB). */
const SAME_STATION_M = 500;
/** Last stops this near each other are one station. */
const SAME_END_M = 1000;

/** Buses, trams …: no train number, so their line, the minute and the last stop have to do. */
const LOCAL = new Set(["BUS", "COACH", "TRAM", "SUBWAY", "FERRY", "FUNICULAR", "AERIAL_LIFT"]);
/** Two files' positions of one local stop: 438 of 439 pairs at 16 places were under 80 m apart. */
const SAME_STOP_M = 150;
/** The same line's last stops: under 200 m apart in two files, another branch's over 1 km. */
const SAME_LOCAL_END_M = 500;

interface Listing {
  row: StopTime;
  /** The timetable file it is from: MOTIS puts the feed's id before the stop's. */
  feed: string;
  /** Class and number of a train, mode and line of a bus or tram. */
  name: string;
  leaves: number;
  at: LatLon;
  /** Only of a bus or tram: its last stop. */
  end?: LatLon;
}

function trainName(row: StopTime): string | undefined {
  // "009561" in DELFI's file, "9561" in SNCF's
  const number = row.tripShortName?.match(/(?:^|\D)0*([1-9]\d*)$/)?.[1];
  if (!number) return;
  if (LONG_DISTANCE.has(row.mode)) return `far ${number}`;
  // a regional train's number has more digits: "3" is a line's
  if (REGIONAL.has(row.mode) && number.length > 2) return `regional ${number}`;
}

function lineName(row: StopTime): string | undefined {
  // "T3" in one file, "3" in the other
  const line = row.routeShortName?.replace(/^\D*0*(?=\d)/, "").toLowerCase();
  if (line && LOCAL.has(row.mode)) return `${row.mode} ${line}`;
}

function point(p?: { lat?: number; lon?: number }): LatLon | undefined {
  return p?.lat === undefined || p.lon === undefined ? undefined : { lat: p.lat, lon: p.lon };
}

function listing(row: StopTime): Listing | undefined {
  const train = trainName(row);
  const name = train ?? lineName(row);
  const feed = row.place.stopId?.match(/^([^_]+)_/)?.[1];
  const at = point(row.place);
  const end = point(row.tripTo);
  if (!name || !feed || !at || !row.place.scheduledDeparture || !(train || end)) return;
  const leaves = Date.parse(row.place.scheduledDeparture);
  return { row, feed, name, leaves, at, ...(train ? {} : { end }) };
}

/** Whether two listings with the same name can be one train or bus. */
function alike(a: Listing, b: Listing): boolean {
  if (Math.abs(a.leaves - b.leaves) > SAME_TRAIN_MS) return false;
  if (!a.end || !b.end) return distanceM(a.at, b.at) <= SAME_STATION_M;
  return (
    a.feed !== b.feed &&
    distanceM(a.at, b.at) <= SAME_STOP_M &&
    distanceM(a.end, b.end) <= SAME_LOCAL_END_M
  );
}

/** How far away the train's last stop is. */
function reach({ row, at }: Listing): number {
  const end = point(row.tripTo);
  return end ? distanceM(at, end) : 0;
}

/** The listing that goes furthest, else the one of the file with most of the board, else with a colour. */
function furthest(group: Listing[], size: Map<string, number>): Listing {
  return group.reduce((a, b) => {
    const further = reach(b) - reach(a);
    if (Math.abs(further) > SAME_END_M) return further > 0 ? b : a;
    const more = (size.get(b.feed) ?? 0) - (size.get(a.feed) ?? 0);
    return more > 0 || (!more && b.row.routeColor && !a.row.routeColor) ? b : a;
  });
}

/** One row of a train's listings: `kept` with what only the others say. */
function merged(kept: Listing, goal: Listing, group: Listing[]): StopTime {
  const row = { ...kept.row, place: { ...kept.row.place } };
  if (reach(goal) - reach(kept) > SAME_END_M) {
    row.headsign = goal.row.headsign;
    row.tripTo = goal.row.tripTo;
  }
  const others = group.filter((l) => l !== kept).map((l) => l.row);
  const alerts = others.flatMap((o) => o.alerts ?? []);
  if (alerts.length) row.alerts = [...(row.alerts ?? []), ...alerts];
  const atStop = others.flatMap((o) => o.place.alerts ?? []);
  if (atStop.length) row.place.alerts = [...(row.place.alerts ?? []), ...atStop];
  // only one of the files may have the platform: the planned and the current one of one row
  const platform = others.find((o) => o.place.scheduledTrack)?.place;
  if (platform && !row.place.track && !row.place.scheduledTrack) {
    row.place.scheduledTrack = platform.scheduledTrack;
    row.place.track = platform.track ?? platform.scheduledTrack;
  }
  return row;
}

/**
 * A train across a border is in the files of both countries, often only as far as the border in
 * one of them ("ICE 76 to Basel Bad Bf" and "to Hamburg"): MOTIS can't tell that they are one.
 * Two files' trains of one class with the same number that leave the same station at the same
 * time are. Kept is the listing with a delay or cancellation, else the one that goes further,
 * else the one from the file with most of this board's departures (the country's own, with the line
 * names people know there). It gets the others' further destination, alerts and platform.
 * With two live reports all listings stay: nobody knows which one is right.
 *
 * Likewise buses and trams near a border (Annemasse's are in the Swiss file too): the same line
 * to the same last stop, leaving the same stop at the same time.
 */
function oncePerTrain(rows: StopTime[]): StopTime[] {
  const groups = new Map<string, Listing[][]>();
  const size = new Map<string, number>();
  for (const row of rows) {
    const l = listing(row);
    if (!l) continue;
    size.set(l.feed, (size.get(l.feed) ?? 0) + 1);
    const known = groups.get(l.name) ?? [];
    groups.set(l.name, known);
    // trams follow each other every few minutes: the nearest in time
    const wait = (group: Listing[]) => Math.abs((group[0]?.leaves ?? 0) - l.leaves);
    const same = known
      .filter((group) => group.every((o) => alike(o, l)))
      .reduce<Listing[] | undefined>((a, b) => (a && wait(a) <= wait(b) ? a : b), undefined);
    if (same) same.push(l);
    else known.push([l]);
  }
  const instead = new Map<StopTime, StopTime | undefined>();
  for (const group of [...groups.values()].flat()) {
    // (a file with the number twice: which of its two trains the other file's is, nobody knows)
    if (group.length < 2 || new Set(group.map((l) => l.feed)).size < group.length) continue;
    const live = group.filter((l) => reported(l.row));
    if (live.length > 1) continue;
    const goal = furthest(group, size);
    for (const l of group) instead.set(l.row, undefined);
    const kept = live[0] ?? goal;
    instead.set(kept.row, merged(kept, goal, group));
  }
  return rows.flatMap((row) => (instead.has(row) ? (instead.get(row) ?? []) : row));
}

/** A departure board as people expect it: each train and bus once. */
export function departures(rows: StopTime[]): StopTime[] {
  return oncePerTrain(oncePerFeed(rows));
}

/** A delay, a cancellation or "on time". */
function reported(s: StopTime): boolean {
  return !!(s.realTime || s.cancelled || s.tripCancelled || s.place.cancelled);
}

function updated(s: StopTime): boolean {
  return reported(s) || !!(s.alerts?.length || s.place.alerts?.length);
}
