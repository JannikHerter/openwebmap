import { distanceM, type LatLon } from "./geo.ts";
import { trainName } from "./names.ts";

/** Fields of a MOTIS stop time used to recognise two listings of one train. */
export interface StopTime {
  mode: string;
  /** Starts with the first departure: "20261229_05:00_de_…". */
  tripId?: string;
  headsign?: string;
  routeColor?: string;
  routeShortName?: string;
  tripShortName?: string;
  /** What the apps show: the line's name, else the trip's. */
  displayName?: string;
  tripFrom?: { stopId?: string; name?: string; lat?: number; lon?: number };
  tripTo?: { stopId?: string; name?: string; lat?: number; lon?: number };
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

// DELFI's station id precedes the platform suffix. Some stop ids also end in _G, or _G_G (Magdeburg Hbf).
function station(id?: string): string | undefined {
  return id?.match(/^(de_de:\d+:\d+)(?::|(?:_G)*$)/)?.[1];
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
  if (!from || !to || !(p.scheduledArrival || p.scheduledDeparture)) return;
  return JSON.stringify([
    s.routeShortName,
    s.tripShortName,
    from,
    to,
    p.scheduledArrival,
    p.scheduledDeparture,
  ]);
}

/** One file may have the train at the platform, another at the station, or at a part of it ("Berlin Hbf (tief)"). */
function sameStation({ place: a }: StopTime, { place: b }: StopTime): boolean {
  const stop = a.parentId || a.stopId;
  if (stop && stop === (b.parentId || b.stopId)) return true;
  const [here, there] = [point(a), point(b)];
  return !!here && !!there && distanceM(here, there) <= SAME_STATION_M;
}

/**
 * DELFI can list one regional train under different trip ids and headsigns, often only one of them with the platform (the
 * operator's and VBB's RE1 in Berlin). Drop only timetable copies, rather the one without the platform. Keep updates where MOTIS
 * put them (a delayed train may be much later) and never choose between conflicting live reports. Two platforms are two
 * trains: an update without one stays beside them, nobody knows which of them it is about.
 */
function oncePerFeed(rows: StopTime[]): StopTime[] {
  const calls = new Map<string, StopTime[]>();
  for (const row of rows) {
    const key = trainCall(row);
    if (key) calls.set(key, [...(calls.get(key) ?? []), row]);
  }
  const instead = new Map<StopTime, StopTime | undefined>();
  const once = (copies: StopTime[]) => {
    // (two reports may name two platforms)
    const tracks = new Map(copies.flatMap((c) => platform(c) ?? []).map((p) => [p.track, p]));
    const [from] = tracks.size === 1 ? tracks.values() : [];
    const updates = copies.filter(updated);
    const kept = updates.length ? updates : [copies.find(platform) ?? copies[0]];
    for (const row of copies) {
      if (!kept.includes(row)) instead.set(row, undefined);
      else if (from && !row.place.track && !row.place.scheduledTrack)
        instead.set(row, { ...row, place: { ...row.place, ...from } });
    }
  };
  for (const copies of calls.values()) {
    if (!copies.every((a) => copies.every((b) => sameStation(a, b)))) continue;
    const tracks = new Set(copies.flatMap((c) => c.place.scheduledTrack || []));
    // (without a platform the number has to be the train's: "3" is a line's)
    const train = /[1-9]\d{2,}$/.test(copies[0]?.tripShortName ?? "");
    if (tracks.size < 2 && train) {
      once(copies);
      continue;
    }
    for (const track of tracks) once(copies.filter((c) => c.place.scheduledTrack === track));
    if (!train || !tracks.size) continue;
    for (const c of copies) if (!platform(c) && !updated(c)) instead.set(c, undefined);
  }
  return rows.flatMap((s) => (instead.has(s) ? (instead.get(s) ?? []) : s));
}

/** The planned and the current platform, if the file has them. */
function platform({ place }: StopTime): { scheduledTrack: string; track: string } | undefined {
  const { scheduledTrack, track } = place;
  return scheduledTrack ? { scheduledTrack, track: track ?? scheduledTrack } : undefined;
}

const REGIONAL = new Set(["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"]);
const LONG_DISTANCE = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"]);
/** Two files' clocks for one train differ by this at most (224 pairs at 12 stations: 0 or 1 min). */
const SAME_TRAIN_MS = 60_000;
/**
 * But one file may not know yet that a long-distance train leaves earlier or later. At 459 stations on
 * three days, 64 numbers were in two countries' files 2 to 34 minutes apart: each time one train (transit.md).
 */
const SAME_FAR_TRAIN_MS = 40 * 60_000;
/** Two files' positions of one station: up to 350 m apart (Basel SBB). */
const SAME_STATION_M = 500;
/** Last stops this near each other are one station. */
const SAME_END_M = 1000;

/** One file ends a train at the last station before the border, another at the first one after it. */
const BORDER_M = 10_000;

interface Listing {
  row: StopTime;
  /** The timetable file it is from: MOTIS puts the feed's id before the stop's. */
  feed: string;
  train: string;
  far?: boolean;
  /** It has one of them at least: a train that ends here has no departure. */
  leaves?: number;
  arrives?: number;
  at: LatLon;
}

const time = (iso?: string) => (iso ? Date.parse(iso) : undefined);

/** How far apart two files' clocks are for one stop of a train: at its departure or its arrival. */
function apart(a: Listing, b: Listing): number {
  const between = (x?: number, y?: number) =>
    x === undefined || y === undefined ? Number.POSITIVE_INFINITY : Math.abs(x - y);
  return Math.min(between(a.leaves, b.leaves), between(a.arrives, b.arrives));
}

/** How much later b leaves than a, or arrives if one of them ends here. */
function later(a: Listing, b: Listing): number {
  const end = a.leaves === undefined || b.leaves === undefined ? "arrives" : "leaves";
  return (b[end] ?? 0) - (a[end] ?? 0);
}

function listing(row: StopTime): Listing | undefined {
  // "009561" in DELFI's file, "9561" in SNCF's
  const number = row.tripShortName?.match(/(?:^|\D)0*([1-9]\d*)$/)?.[1];
  const far = LONG_DISTANCE.has(row.mode);
  // a regional train's number has more digits: "3" is a line's
  if (!number || !(far || (REGIONAL.has(row.mode) && number.length > 2))) return;
  const p = row.place;
  const feed = p.stopId?.match(/^([^_]+)_/)?.[1];
  const leaves = time(p.scheduledDeparture);
  const arrives = time(p.scheduledArrival);
  if (!feed || !(leaves || arrives) || p.lat === undefined || p.lon === undefined) return;
  return {
    row,
    feed,
    train: `${far ? "far" : "regional"} ${number}`,
    far,
    leaves,
    arrives,
    at: { lat: p.lat, lon: p.lon },
  };
}

type End = "tripTo" | "tripFrom";

/** How far away the train's last stop is, or its first one. */
function reach({ row, at }: Listing, end: End = "tripTo"): number {
  const { lat, lon } = row[end] ?? {};
  return lat === undefined || lon === undefined ? 0 : distanceM(at, { lat, lon });
}

/** Ends this far from each other aren't one city's two stations. */
const APART_M = 50_000;

/**
 * How much further b goes than a, or comes from. Two ends far from each other, but about as far from here, say nothing: from
 * Berlin the border at Padborg is further than København behind it. There the file that knows more of the way counts.
 * (Not always right if each file has another part of the way: no such train in 3,363 pairs. And at a train's own end
 * the way is no longer than the distance: there the further start wins.)
 */
function beyond(a: Listing, b: Listing, end: End = "tripTo"): number {
  const [near, far] = [reach(a, end), reach(b, end)];
  const [aFrom, aTo, bFrom, bTo] = [a.row.tripFrom, a.row.tripTo, b.row.tripFrom, b.row.tripTo].map(
    point,
  );
  if (!aFrom || !aTo || !bFrom || !bTo) return far - near;
  const apart = end === "tripTo" ? distanceM(aTo, bTo) : distanceM(aFrom, bFrom);
  if (apart < APART_M || apart < 4 * Math.abs(far - near)) return far - near;
  return distanceM(bFrom, bTo) - distanceM(aFrom, aTo);
}

/** The listing that goes furthest, else the one of the file with most of the board's trains. */
function furthest(group: Listing[], size: Map<string, number>): Listing {
  return group.reduce((a, b) => {
    const further = beyond(a, b);
    if (Math.abs(further) > SAME_END_M) return further > 0 ? b : a;
    return (size.get(b.feed) ?? 0) > (size.get(a.feed) ?? 0) ? b : a;
  });
}

/**
 * Whose time counts: the file's with most of the board's trains, if it has twice as many as the one with the
 * earliest time: that's nearly always the country's own. Else the earliest, so that nobody misses the train.
 */
function mainFile(group: Listing[], size: Map<string, number>): Listing {
  const trains = (l: Listing) => size.get(l.feed) ?? 0;
  const main = group.reduce((a, b) => (trains(b) > trains(a) ? b : a));
  const first = group.reduce((a, b) => (later(a, b) < 0 ? b : a));
  return trains(main) >= 2 * trains(first) ? main : first;
}

/**
 * One file has the number twice, as DELFI RJX 260 "to Salzburg" and "to München": which of the two the
 * other file's train is, nobody knows, or whether they are one. Both stay. But it is one of them, so
 * its own row would be a third: without a report of its own it goes, if theirs go as far, and they
 * get its platform and alerts.
 */
function covered(group: Listing[]): Listing[] {
  const twice = group.filter((l) => group.some((o) => o !== l && o.feed === l.feed));
  if (new Set(twice.map((l) => l.feed)).size > 1) return [];
  const far = Math.max(...twice.map((l) => reach(l)));
  return group.filter((l) => !twice.includes(l) && !reported(l.row) && reach(l) - far <= BORDER_M);
}

/** The listing that comes from furthest away. */
const start = (group: Listing[]): Listing =>
  group.reduce((a, b) => (beyond(a, b, "tripFrom") > 0 ? b : a));

/** One row of a train's listings: `kept` with what only the others say. */
function merged(kept: Listing, goal: Listing, origin: Listing, group: Listing[]): StopTime {
  const row = { ...kept.row, place: { ...kept.row.place } };
  if (beyond(kept, goal) > SAME_END_M) {
    row.headsign = goal.row.headsign;
    row.tripTo = goal.row.tripTo;
  }
  if (beyond(kept, origin, "tripFrom") > SAME_END_M) row.tripFrom = origin.row.tripFrom;
  const others = group.filter((l) => l !== kept).map((l) => l.row);
  const alerts = others.flatMap((o) => o.alerts ?? []);
  if (alerts.length) row.alerts = [...(row.alerts ?? []), ...alerts];
  const atStop = others.flatMap((o) => o.place.alerts ?? []);
  if (atStop.length) row.place.alerts = [...(row.place.alerts ?? []), ...atStop];
  // only one of the files may have the platform: the planned and the current one of one row
  const from = others.map(platform).find((p) => p);
  if (from && !row.place.track && !row.place.scheduledTrack) Object.assign(row.place, from);
  return row;
}

/** The country a stop is in, where its id is an IFOPT: "at" of "de_at:49:1349". */
const stopCountry = (id?: string) => id?.match(/^[^_]+_([a-z]{2}):/)?.[1];

/**
 * Two files of one train may both end at the border, and people stay seated there: at Wien, ÖBB's RJ 250 "to Praha" and DELFI's
 * "to Berlin" both end at Břeclav. How far those are, no row says. But another country's file has a train from
 * Austria only because it goes there, so it knows the way ahead better than Austria's own. The country is the one where the
 * train starts, not this station's: else S6 5412 would go to Garmisch, and at Mittenwald to München.
 * Undefined if that doesn't tell: the files disagree. (Without that country only one of them may name a place.)
 */
function destination(last: Listing, group: Listing[]): string | undefined {
  const end = point(last.row.tripTo);
  const onward = group.filter(({ row }) => {
    const to = point(row.tripTo);
    return (
      end && to && distanceM(end, to) <= SAME_END_M && goesOn(row) && words(row.headsign).length > 0
    );
  });
  // (of the listings that nobody else's starts further away than: they have to agree, whatever their order)
  const first = group.filter((l) => group.every((o) => beyond(l, o, "tripFrom") <= SAME_END_M));
  const countries = new Set(first.flatMap((l) => stopCountry(l.row.tripFrom?.stopId) ?? []));
  const [home] = countries.size === 1 ? countries : [];
  const foreign = home ? onward.filter((l) => country(l) !== home) : [];
  const names = (foreign.length ? foreign : onward).map((l) => l.row.headsign ?? "");
  // ("Berlin" is "Berlin Gesundbrunnen", but "Frankfurt (Main)" isn't "Frankfurt (Oder)"; the one that says most, in whatever order)
  const agree = names.every((a) => names.every((b) => samePlace(a, b)));
  const [most] = names.sort((a, b) => words(b).length - words(a).length || (a < b ? -1 : 1));
  return agree ? most : undefined;
}

function replace(
  instead: Map<StopTime, StopTime | undefined>,
  group: Listing[],
  kept: Listing,
  goal: Listing,
  headsign?: string,
) {
  for (const l of group) instead.set(l.row, undefined);
  const row = merged(kept, goal, start(group), group);
  // The file that goes further may have only a line number ("62"), the other "EC 114".
  if (kept.far && LINE_NUMBER.test(row.displayName ?? "")) {
    const names = new Set(group.flatMap((l) => trainName(l.row) ?? []));
    const [name] = names;
    if (names.size === 1 && name) row.displayName = name;
  }
  if (headsign && !samePlace(headsign, row.headsign)) row.headsign = headsign;
  instead.set(kept.row, row);
}

/** Whether one goes where the other comes from (or a file doesn't say where from and to). */
function opposite({ row: a }: Listing, { row: b }: Listing): boolean {
  const [aFrom, aTo, bFrom, bTo] = [a.tripFrom, a.tripTo, b.tripFrom, b.tripTo].map(point);
  if (!aFrom || !aTo || !bFrom || !bTo) return true;
  const together = distanceM(aTo, bTo);
  return distanceM(aTo, bFrom) < together && distanceM(bTo, aFrom) < together;
}

/** "fr" of "fr-sncf-tgv-intercites-ter". */
const country = (l: Listing) => l.feed.split("-")[0];

/**
 * Joins the listings of one long-distance train that two countries' files have at different times. Not two files
 * of one country: two operators there may both have a train 9250, one to Milano, one to Marseille. Not when a
 * file has the number twice: it may mean two trains. Nor with a live report: whether it is about the
 * other file's time, nobody knows.
 */
function despiteTimes(groups: Listing[][]): Listing[][] {
  const near: Listing[][][] = [];
  for (const group of groups) {
    const same = near.find((n) =>
      n
        .flat()
        .every((o) =>
          group.every(
            (l) =>
              l.far &&
              apart(o, l) <= SAME_FAR_TRAIN_MS &&
              distanceM(o.at, l.at) <= SAME_STATION_M &&
              !opposite(o, l),
          ),
        ),
    );
    if (same) same.push(group);
    else near.push([group]);
  }
  return near.flatMap((n) => {
    const all = n.flat();
    const countries = n.flatMap((group) => [...new Set(group.map(country))]);
    const joined =
      new Set(all.map((l) => l.feed)).size === all.length &&
      new Set(countries).size === countries.length &&
      !all.some((l) => reported(l.row));
    return joined ? [all] : n;
  });
}

/**
 * A train across a border is in the files of both countries, often only as far as the border in
 * one of them ("ICE 76 to Basel Bad Bf" and "to Hamburg"): MOTIS can't tell that they are one.
 * Two files' trains of one class with the same number that leave the same station at the same
 * time are, or arrive there (one that ends there only does that). Kept is the listing with a delay
 * or cancellation, else the one that goes further, else the one from the file with most of this
 * board's trains (the country's own, with the line names people know there). It gets the others'
 * further origin and destination, alerts and platform.
 * With two live reports all listings stay: nobody knows which one is right.
 * If the files' times differ, the one with most of this board's trains has the say.
 */
function oncePerTrain(all: StopTime[], arrivals: boolean): StopTime[] {
  const { rows, whole } = withoutParts(all);
  const trains = new Map<string, Listing[][]>();
  const size = new Map<string, number>();
  // (with the parts: without them another file could have the say, for trains that have none)
  for (const row of all) {
    const l = listing(row);
    if (l) size.set(l.feed, (size.get(l.feed) ?? 0) + 1);
  }
  for (const row of rows) {
    const l = listing(row);
    if (!l) continue;
    const known = trains.get(l.train) ?? [];
    trains.set(l.train, known);
    const same = known.find((group) =>
      group.every((o) => apart(o, l) <= SAME_TRAIN_MS && distanceM(o.at, l.at) <= SAME_STATION_M),
    );
    if (same) same.push(l);
    else known.push([l]);
  }
  const instead = new Map<StopTime, StopTime | undefined>();
  for (const group of [...trains.values()].flatMap(despiteTimes)) {
    if (group.length < 2) continue;
    if (new Set(group.map((l) => l.feed)).size < group.length) {
      const third = covered(group);
      if (!third.length) continue;
      const both = group.filter((l) => !third.includes(l));
      // (from Salzburg and from München: a third from München doesn't make both start there)
      const from = start(third);
      const further = beyond(start(both), from, "tripFrom") > BORDER_M;
      for (const l of third) instead.set(l.row, undefined);
      for (const l of both) instead.set(l.row, merged(l, l, further ? from : l, [l, ...third]));
      continue;
    }
    const live = group.filter((l) => reported(l.row));
    if (live.length > 1) continue;
    const goal = furthest(group, size);
    const best = wholeOne(group, whole, arrivals);
    if (best) {
      // (a file that goes further than DELFI's trip, but not to where people stay seated to, doesn't name the train's end)
      const { headsign } = best.row;
      const own =
        goesOn(best.row) && words(headsign).length > 0 && !sameWord(headsign, goal.row.headsign);
      replace(instead, group, best, own ? best : goal);
      continue;
    }
    const differ = group.some((a) => group.some((b) => later(a, b) > SAME_TRAIN_MS));
    const kept = live[0] ?? (differ ? mainFile(group, size) : goal);
    // (the last stop that the row will have)
    const end = beyond(kept, goal) > SAME_END_M ? goal : kept;
    replace(instead, group, kept, goal, destination(end, group));
  }
  return rows.flatMap((row) => (instead.has(row) ? (instead.get(row) ?? []) : row));
}

/**
 * A way over a station in between is at most this much longer than the straight line, as the crow flies: 1.06 at most in the pairs
 * of the trial (transit.md), but 1.12 for a portion that leaves the way (Köln – Innsbruck, if the train goes to Wien).
 */
const DETOUR = 1.1;

/** Whether the train of `row` passes where the one of `part` ends (or comes from there), as far as that can be told. */
function onWay(part: StopTime, row: StopTime, end: End): boolean {
  const [here, a, b] = [point(part.place), point(part[end]), point(row[end])];
  if (!here || !a || !b) return false;
  return (
    distanceM(a, b) <= SAME_END_M ||
    (distanceM(here, a) <= distanceM(here, b) &&
      distanceM(here, a) + distanceM(a, b) <= DETOUR * distanceM(here, b))
  );
}

/** Whether `row` is the same file's listing of a long-distance train of which `part` has only a part of the way. */
function hasPart(part: Listing, row: Listing): boolean {
  const same = (x?: number, y?: number) => x === undefined || y === undefined || x === y;
  return (
    part.feed === row.feed &&
    apart(part, row) === 0 &&
    same(part.leaves, row.leaves) &&
    same(part.arrives, row.arrives) &&
    distanceM(part.at, row.at) <= SAME_STATION_M &&
    onWay(part.row, row.row, "tripTo") &&
    onWay(part.row, row.row, "tripFrom")
  );
}

/** The line's own number in the file ("27", "12N"), not the name on the train ("RJ"). */
const LINE_NUMBER = /^\d+[A-Z]?$/;
const numbered = (s: StopTime) => LINE_NUMBER.test(s.routeShortName ?? "");

/**
 * DELFI has long-distance trains twice: "RJ" 174 Štúrovo – Děčín, on to Kiel, and "27" 174 Kúty – Děčín. The second, by the
 * line's number, has only a part of the first's way, so it goes. Only if it ends where its headsign says: else people stay
 * seated in it to somewhere further. Two with names stay both: Renfe's "Intercity" 622 to Ourense and to Vigo are two portions.
 * `whole`: the listings that had such a part.
 */
function withoutParts(rows: StopTime[]): { rows: StopTime[]; whole: Set<StopTime> } {
  const trains = new Map<string, Listing[]>();
  for (const row of rows) {
    const l = listing(row);
    if (l?.far) trains.set(l.train, [...(trains.get(l.train) ?? []), l]);
  }
  const skip = new Set<StopTime>();
  const parts = new Map<Listing, Listing[]>();
  for (const group of trains.values()) {
    for (const part of group) {
      const { row } = part;
      if (!numbered(row) || updated(row) || !row.headsign) continue;
      if (row.headsign !== row.tripTo?.name) continue;
      const all = group.find((o) => !numbered(o.row) && hasPart(part, o));
      if (!all) continue;
      skip.add(row);
      parts.set(all, [...(parts.get(all) ?? []), part]);
    }
  }
  // (the copy may be the one with the platform)
  const whole = new Map(
    [...parts].map(([all, copies]) => [all.row, merged(all, all, all, [all, ...copies])]),
  );
  return {
    rows: rows.filter((s) => !skip.has(s)).map((s) => whole.get(s) ?? s),
    whole: new Set(whole.values()),
  };
}

/** Words that the stations of many cities have. */
const COMMON = /^(hbf|(haupt)?bahnhof|tief|bad|centraal|central|flughafen|gare)$/;

/** A place's own words: "S+U Berlin Hauptbahnhof" and "Berlin Hbf (tief)" are both "berlin"; "Hauptbahnhof" has none, nor what comes after "via". */
function words(name = ""): string[] {
  const plain = name
    .toLowerCase()
    .replace(/(^|[\s(])(via|über)\s.*$/, "")
    .replace(/[äöüøłđß]/g, (c) => ({ ä: "ae", ü: "ue", ł: "l", đ: "d", ß: "ss" })[c] ?? "oe");
  // ("Břeclav" is "Breclav" in DELFI's file)
  const letters = plain.normalize("NFD").replace(/\p{M}/gu, "");
  return (letters.match(/\p{L}{3,}/gu) ?? []).filter((w) => !COMMON.test(w));
}

const sameWord = (a?: string, b?: string) => words(a).some((w) => words(b).includes(w));

/** Whether one of them has all words of the other. */
function samePlace(a?: string, b?: string): boolean {
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return false;
  return x.every((w) => y.includes(w)) || y.every((w) => x.includes(w));
}

/** Whether people stay seated in it to somewhere further than its last stop: the headsign names another place. */
function goesOn({ headsign, tripTo }: StopTime): boolean {
  return !!headsign && headsign !== tripTo?.name && !sameWord(headsign, tripTo?.name);
}

/**
 * The listing of a train that DELFI has twice (withoutParts), if it is as good as the other files': they often end at the border,
 * and so does its row, but its trip goes on in the next one, and has all stops. Not with another time or report in one of them.
 * On a board of arrivals the way to here counts: one that comes from further away stays (ŽSR's rj 175 has the stops from Hamburg
 * on, DELFI's those from Děčín).
 */
function wholeOne(group: Listing[], whole: Set<StopTime>, arrivals: boolean): Listing | undefined {
  const all = group.find((l) => whole.has(l.row));
  if (!all) return;
  const others = group.filter((l) => l !== all);
  const good = others.every(
    (o) =>
      !reported(o.row) &&
      apart(all, o) <= SAME_TRAIN_MS &&
      (arrivals || goesOn(all.row) || reach(o) - reach(all) <= BORDER_M),
  );
  if (!good) return;
  const first = start(group);
  return arrivals && !reported(all.row) && beyond(all, first, "tripFrom") > BORDER_M ? first : all;
}

const LOCAL = new Set(["BUS", "COACH", "TRAM", "SUBWAY", "FERRY", "FUNICULAR", "AERIAL_LIFT"]);
/** Two files' positions of one local stop: under 80 m apart in 438 of 439 pairs (transit.md). */
const SAME_STOP_M = 150;
/** First and last stops: under 200 m apart for one bus, over 1 km for another branch of its line. */
const SAME_TERMINUS_M = 500;

interface Ride extends Listing {
  /** The trip's own number, if the file has them for buses ("30217", as SNCF's). */
  number?: string;
  starts: number;
  from: LatLon;
  to: LatLon;
}

function point(p?: { lat?: number; lon?: number }): LatLon | undefined {
  return p?.lat === undefined || p.lon === undefined ? undefined : { lat: p.lat, lon: p.lon };
}

function ride(row: StopTime): Ride | undefined {
  // "T3" in one file, "3" in the other
  const line = row.routeShortName?.replace(/^\D*0*(?=\d)/, "").toLowerCase();
  const leaves = time(row.place.scheduledDeparture);
  const arrives = time(row.place.scheduledArrival);
  const feed = row.place.stopId?.match(/^([^_]+)_/)?.[1];
  const start = row.tripId
    ?.match(/^(\d{4})(\d\d)(\d\d)_(\d\d):(\d\d)_/)
    ?.slice(1)
    .map(Number);
  const at = point(row.place);
  const from = point(row.tripFrom);
  const to = point(row.tripTo);
  if (
    !LOCAL.has(row.mode) ||
    !line ||
    !(leaves || arrives) ||
    !feed ||
    !start ||
    !at ||
    !from ||
    !to
  )
    return;
  // a loop runs both ways from the same stop at the same time: nothing here tells them apart
  if (distanceM(from, to) <= SAME_TERMINUS_M) return;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = start;
  // (after midnight a trip of the day before starts at "24:30")
  const starts = Date.UTC(year, month - 1, day, hour, minute);
  return {
    row,
    feed,
    train: `${row.mode} ${line}`,
    // (shorter ones are often counted from 1 in each file)
    number: row.tripShortName?.match(/^0*([1-9]\d{3,})$/)?.[1],
    leaves,
    arrives,
    at,
    starts,
    from,
    to,
  };
}

function sameRide(a: Ride, b: Ride): boolean {
  return (
    a.feed !== b.feed &&
    apart(a, b) <= SAME_TRAIN_MS &&
    Math.abs(a.starts - b.starts) <= SAME_TRAIN_MS &&
    distanceM(a.at, b.at) <= SAME_STOP_M &&
    ((a.number !== undefined && a.number === b.number) ||
      (distanceM(a.from, b.from) <= SAME_TERMINUS_M && distanceM(a.to, b.to) <= SAME_TERMINUS_M))
  );
}

/**
 * Buses and trams near a border can be in both countries' files too (Annemasse's are in the
 * Swiss one). The line and the time at the first stop and at this one have to be the same, and
 * the first and last stop too unless both files give the trip the same number. Kept is the listing with a delay or
 * cancellation, else the one from the file with most of this board's buses and trams, else one
 * with the line's colour. With two live reports all stay.
 */
function oncePerRide(rows: StopTime[]): StopTime[] {
  const lines = new Map<string, Ride[]>();
  const size = new Map<string, number>();
  for (const row of rows) {
    const l = ride(row);
    if (!l) continue;
    size.set(l.feed, (size.get(l.feed) ?? 0) + 1);
    const line = lines.get(l.train);
    if (line) line.push(l);
    else lines.set(l.train, [l]);
  }
  const instead = new Map<StopTime, StopTime | undefined>();
  for (const line of lines.values()) {
    const pairs = line.flatMap((a, i) =>
      line
        .slice(i + 1)
        .filter((b) => sameRide(a, b))
        .map((b) => ({ a, b, apart: apart(a, b) })),
    );
    // the closest first: trams can follow each other every minute
    pairs.sort((x, y) => x.apart - y.apart);
    const groups = new Map<Ride, Ride[]>(line.map((l) => [l, [l]]));
    for (const { a, b } of pairs) {
      const x = groups.get(a) ?? [];
      const y = groups.get(b) ?? [];
      if (x === y || !x.every((l) => y.every((o) => sameRide(l, o)))) continue;
      x.push(...y);
      for (const l of y) groups.set(l, x);
    }
    for (const group of new Set(groups.values())) {
      const live = group.filter((l) => reported(l.row));
      if (group.length < 2 || live.length > 1) continue;
      const kept =
        live[0] ??
        group.reduce((a, b) => {
          const more = (size.get(b.feed) ?? 0) - (size.get(a.feed) ?? 0);
          return more > 0 || (!more && b.row.routeColor && !a.row.routeColor) ? b : a;
        });
      replace(instead, group, kept, kept);
    }
  }
  return rows.flatMap((row) => (instead.has(row) ? (instead.get(row) ?? []) : row));
}

/** A board of departures or arrivals as people expect it: each train, bus and tram once. */
export function departures(rows: StopTime[], arrivals = false): StopTime[] {
  return oncePerRide(oncePerTrain(oncePerFeed(rows), arrivals));
}

/** A delay, a cancellation or "on time". */
function reported(s: StopTime): boolean {
  return !!(s.realTime || s.cancelled || s.tripCancelled || s.place.cancelled);
}

function updated(s: StopTime): boolean {
  return reported(s) || !!(s.alerts?.length || s.place.alerts?.length);
}
