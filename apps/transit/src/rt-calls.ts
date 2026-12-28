// Some feeds need more than MOTIS' match by sequence OR stop id. In particular Renfe
// reports an observation time alongside a delay. Taking it for a predicted arrival
// would move a train by hours. Rebuild only the matched calls and their deviations.
import { existsSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { field, fields, int32 } from "./gtfs-rt.ts";

type Call = [sequence: number, id: string, arrival: number, departure: number];
type Trip = { route: string; days: Record<string, number>; calls: Call[] };
export interface FoliRun {
  trip: string;
  date: string;
  route: string;
  direction: string;
  calls: [sequence: number, stop: string, code: string, arrival: number, departure: number][];
}

export interface RtIndex {
  foli?(feed: string, line: string, origin: string, departure: number): FoliRun | undefined;
  version(feed: string): string | undefined;
  route(feed: string, name: string): string | undefined;
  trip(feed: string, id: string): Trip | undefined;
  /** The trips that run on a day, by their id. */
  running(feed: string, date: string): Map<string, Trip>;
}

export function loadRtIndex(path: string): RtIndex | undefined {
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  let foli: StatementSync | undefined; // older imports have no Föli table
  const version = db.prepare("SELECT version FROM versions WHERE feed=?");
  const route = db.prepare("SELECT route FROM lines WHERE feed=? AND name=?");
  const trip = db.prepare("SELECT route,days,calls FROM trips WHERE feed=? AND trip=?");
  const all = db.prepare("SELECT trip,route,days,calls FROM trips WHERE feed=?");
  const parsed = (r: Record<string, unknown>): Trip => ({
    route: String(r.route),
    days: JSON.parse(String(r.days)),
    calls: JSON.parse(String(r.calls)),
  });
  const days = new Map<string, { date: string; trips: Map<string, Trip> }>();
  return {
    foli(feed, line, origin, departure) {
      foli ??= db.prepare(
        "SELECT trip,date,route,direction,calls FROM foli_runs WHERE feed=? AND line=? AND origin=? AND departure=? LIMIT 2",
      );
      const rows = foli.all(feed, line, origin, departure);
      const r = rows[0];
      if (!r || rows.length !== 1) return;
      return {
        trip: String(r.trip),
        date: String(r.date),
        route: String(r.route),
        direction: String(r.direction),
        calls: JSON.parse(String(r.calls)),
      };
    },
    version(feed) {
      return version.get(feed)?.version as string | undefined;
    },
    route(feed, name) {
      return route.get(feed, name)?.route as string | undefined;
    },
    trip(feed, id) {
      const r = trip.get(feed, id);
      return r && parsed(r);
    },
    running(feed, date) {
      let day = days.get(feed);
      if (day?.date !== date) {
        day = { date, trips: new Map() };
        for (const r of all.iterate(feed)) {
          const trip = parsed(r);
          if (trip.days[date]) day.trips.set(String(r.trip), trip);
        }
        days.set(feed, day);
      }
      return day.trips;
    },
  };
}

const decoder = new TextDecoder();
type EventTime = { time?: number; delay?: number };
function event(buf: Uint8Array, from: number, to: number) {
  const ev: EventTime = {};
  fields(buf, from, to, (n, w, v, end) => {
    if (w === 0 && n === 1) ev.delay = int32(buf, end);
    if (w === 0 && n === 2) ev.time = v;
  });
  return ev;
}

function stop(buf: Uint8Array, from: number, to: number) {
  let seq: number | undefined,
    id = "",
    relation = 0,
    arr: EventTime | undefined,
    dep: EventTime | undefined;
  fields(buf, from, to, (n, w, a, b) => {
    if (n === 1 && w === 0) seq = a;
    if (n === 2 && w === 2) arr = event(buf, a, b);
    if (n === 3 && w === 2) dep = event(buf, a, b);
    if (n === 4 && w === 2) id = decoder.decode(buf.subarray(a, b));
    if (n === 5 && w === 0) relation = a;
  });
  return { seq, id, relation, arr, dep };
}

type StopUpdate = ReturnType<typeof stop>;

/** Whether the trip calls at all these stops, in this order. */
function callsAt(trip: Trip, updates: StopUpdate[]) {
  let next = 0;
  for (const [, id] of trip.calls) if (id === updates[next]?.id) next++;
  return next === updates.length;
}

/** Whether every time without its delay is the trip's planned one at that stop. */
function plannedAt(trip: Trip, midnight: number, updates: StopUpdate[]) {
  let times = 0;
  for (const u of updates)
    for (const n of [2, 3] as const) {
      const ev = n === 2 ? u.arr : u.dep;
      if (!ev?.time || ev.delay === undefined) continue;
      const planned = ev.time - ev.delay - midnight;
      if (!trip.calls.some((c) => c[1] === u.id && Math.abs(c[n] - planned) <= 60)) return false;
      times++;
    }
  return times > 1;
}

/**
 * The timetable's id for a trip whose live id comes from another export of the same
 * timetable: the one trip of the day with these stops in this order that has the long number
 * of the live id in its own, else the one that is planned at these times.
 */
function renumbered(trips: Map<string, Trip>, id: string, date: string, updates: StopUpdate[]) {
  const numbers = new Set(id.match(/\d{5,}/g));
  const same: string[] = [];
  const timed: string[] = [];
  for (const [own, trip] of trips) {
    const number = own.match(/\d{5,}/g)?.some((n) => numbers.has(n));
    // A number that several trips have (a date, a period) doesn't tell them apart.
    if (number) same.push(own);
    if (updates.length > 1 && callsAt(trip, updates))
      if (plannedAt(trip, trip.days[date] ?? 0, updates)) timed.push(own);
  }
  const [first] = same;
  if (first && same.length === 1 && callsAt(trips.get(first) as Trip, updates)) return first;
  return timed.length === 1 ? timed[0] : undefined;
}

/**
 * How the calls are checked. "running": the feed has only trips that are on their way or
 * leave soon. "renumbered": its trip ids come from another export of the timetable.
 */
export type CallsMode = "calls" | "renfe" | "running" | "renumbered";

/** One scheduled trip or cancellation, on a day it actually runs. */
function checkedTrip(
  buf: Uint8Array,
  from: number,
  to: number,
  at: number,
  feed: string,
  index: RtIndex,
  mode: CallsMode,
) {
  const renfe = mode === "renfe";
  let id = "",
    route = "",
    date = "",
    relation = 0,
    timestamp: number | undefined,
    delay: number | undefined;
  const updates: StopUpdate[] = [];
  fields(buf, from, to, (n, w, a, b) => {
    if (n === 1 && w === 2)
      fields(buf, a, b, (key, wire, v, end) => {
        if (key === 1 && wire === 2) id = decoder.decode(buf.subarray(v, end));
        if (key === 3 && wire === 2) date = decoder.decode(buf.subarray(v, end));
        if (key === 4 && wire === 0) relation = v;
        if (key === 5 && wire === 2) route = decoder.decode(buf.subarray(v, end));
      });
    if (n === 2 && w === 2) updates.push(stop(buf, a, b));
    if (n === 4 && w === 0) timestamp = a;
    if (n === 5 && w === 0) delay = int32(buf, b);
  });
  // Atoumod includes old trips in fresh snapshots. Only take timestamped predictions.
  const atoumod = feed === "fr-agregat-normandie";
  if (atoumod && (timestamp === undefined || relation !== 0)) return;
  const moveuskadi = feed === "es-euskadi-euskotren" || feed === "es-euskadi-tuvisa";
  if (moveuskadi && (timestamp === undefined || !date || !route || relation !== 0)) return;
  // No guessing the service day at night (including undated cancellations). Some
  // publishers give a bus after midnight the next day's date: with another id
  // nothing else would show it.
  if (!date || mode === "renumbered") {
    const time = new Date(at * 1000);
    if (time.getUTCHours() < 4 || time.getUTCHours() >= 22) return;
    date ||= time.toISOString().slice(0, 10).replaceAll("-", "");
  }
  if (!id || !/^\d{8}$/.test(date) || (relation !== 0 && relation !== 3)) return;
  let trip: Trip | undefined;
  if (mode === "renumbered") {
    // A cancellation has no times to check the found trip by.
    if (relation === 3 || !updates.length) return;
    const day = index.running(feed, date);
    const own = renumbered(day, id, date, updates);
    if (!own) return;
    id = own;
    trip = day.get(id);
    route = ""; // from the other export too
  } else trip = index.trip(feed, id);
  const midnight = trip?.days[date];
  if (!trip || !midnight || (route && route !== trip.route)) return;
  // Rome names the calendar day for some buses of the service day before, and
  // may move their predictions by a day too. Then only the start gives them away:
  // nearly a day ahead, for a bus that is on the road.
  if (mode === "running" && midnight + (trip.calls[0]?.[3] ?? 0) > at + 3 * 3600) return;
  const parts = [
    field(1, [field(1, id), field(3, date), field(4, relation), field(5, trip.route)]),
  ];
  if (relation === 3) return field(3, parts);
  if (timestamp !== undefined && (timestamp < at - 300 || timestamp > at + 60)) return;
  // Atoumod sends calls out of order and counts stops missing from the GTFS.
  // Restore their relative order, then check it against unique timetable stops.
  if (atoumod) {
    updates.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    if (updates.some((u, i) => u.seq === undefined || u.seq === updates[i - 1]?.seq)) return;
  }
  // Irigo numbers calls from 1, its timetable from 0. Both need unique stop IDs.
  const byName = atoumod || feed === "fr-irigo";
  let previous = -1,
    lastDelay = 0;
  for (const u of updates) {
    if (moveuskadi && (!u.id || u.seq === undefined)) return;
    const matches = trip.calls.filter(
      ([seq, name]) =>
        (u.id ? u.id === name : !byName && u.seq !== undefined) &&
        (byName || u.seq === undefined || u.seq === seq),
    );
    const call = matches[0];
    if (!call || matches.length !== 1 || call[0] <= previous || u.relation > 2) return;
    previous = call[0];
    // Euskotren repeats hours of schedules as absolute times, sometimes also
    // the first stop of a live trip. Never propagate a delay across such a gap.
    if (moveuskadi && u.dep?.delay === undefined) {
      if (parts.length > 1) return;
      continue;
    }
    const out = [field(1, call[0]), field(4, call[1])];
    if (u.relation !== 0) out.push(field(5, u.relation));
    else
      for (const n of [2, 3] as const) {
        const ev = n === 2 ? u.arr : u.dep;
        if (!ev) continue;
        // Some Kraków buses have a zero timestamp for the absent first arrival.
        const planned = midnight + call[n];
        if (renfe && (ev.delay === undefined || ev.delay !== delay)) return;
        const diff = ev.time && !renfe ? ev.time - planned : ev.delay;
        if (diff === undefined) continue;
        if (
          diff < -3600 ||
          diff > 43200 ||
          (ev.delay !== undefined && Math.abs(ev.delay - diff) > 60)
        )
          return;
        lastDelay = diff;
        out.push(field(n, field(1, diff)));
      }
    if (out.length > 2) parts.push(field(2, out));
  }
  // Renfe can report a single call, long before the next station. Its delay
  // still applies downstream until the trip ends or the feed goes stale.
  const last = trip.calls.at(-1);
  if (parts.length < 2 || !last || midnight + last[3] + lastDelay < at - 600) return;
  return field(3, parts);
}

/** Shared downloads are split by timetable, including when just one file was imported. */
export function checkedCalls(
  buf: Uint8Array,
  at: number,
  feed: string,
  index: RtIndex,
  mode: CallsMode,
) {
  const out: Uint8Array[] = [];
  fields(buf, 0, buf.length, (n, w, a, b) => {
    if (w !== 2) return;
    if (n === 1) out.push(field(1, buf.subarray(a, b)));
    if (n !== 2) return;
    let id: Uint8Array | undefined, update: Buffer | undefined;
    fields(buf, a, b, (key, wire, v, end) => {
      if (wire !== 2) return;
      if (key === 1) id = buf.subarray(v, end);
      if (key === 3) update = checkedTrip(buf, v, end, at, feed, index, mode);
    });
    if (id && update) out.push(field(2, [field(1, id), update]));
  });
  return Buffer.concat(out);
}
