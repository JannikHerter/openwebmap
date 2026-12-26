// Does the finished service keep its word? (../README.md)
//
//     node check.ts <MOTIS url> <ch|de> <GTFS of days_to_gtfs.py> <questions a day> <seed> <day files…> > rows.tsv
//
// Asks the service's own code for connections and their chances and sends a traveller along each of them through what really
// happened. A day's file needs those of the days around it next to it. `ONLY=3` (a question) with `TRACE=1` tells the trips.
// `KNOWS=stop` or `KNOWS=app`: what a traveller hears on the way, see `KNOWS`.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  type ArrivalChances,
  Motis,
  type MotisItinerary,
  type PlanOffset,
} from "../../src/motis.ts";
import { askForChances, chancesOf } from "../../src/strategy/chances.ts";

const [url = "", country = "", gtfs = "", perDay = "", seed = "", ...files] = process.argv.slice(2);
const motis = new Motis(url);
const MIN = 60_000;
const NEVER = Number.POSITIVE_INFINITY;
/** A cancellation is known this long before the departure, as in ../src/world.rs. */
const NOTICE = 10 * MIN;
/** Who already had to change the plan looks for something else when a vehicle is this late. */
const OVERDUE = 20 * MIN;
/** Then nobody is there any more. */
const GIVE_UP = 36 * 60 * MIN;

/**
 * What somebody knows who has to change the plan. `all`: how late every vehicle is, everywhere, and what is cancelled, ten minutes
 * before. `stop`: that of the vehicles at the stop where they stand, as on a departure board. `app`: the timetable, which is all that
 * the app has where there is no live data, and that a vehicle they wait for hasn't come.
 */
const KNOWS = process.env.KNOWS ?? "all";
if (!["all", "stop", "app"].includes(KNOWS)) throw new Error(`KNOWS=${KNOWS}?`);

interface Call {
  stop: string;
  arr: number;
  dep: number;
  /** What happened; NEVER: didn't stop here. */
  realArr: number;
  realDep: number;
  /** Nobody reported how late: it counts as late as at the stop before it, or as at the first one that was reported. */
  noArr: boolean;
  noDep: boolean;
}
type Trip = Call[];

const table = (name: string) =>
  readFileSync(`${gtfs}/${name}.txt`, "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","));
const place = new Map(table("stops").map((r) => [r[0] ?? "", { lat: r.at(-2), lon: r.at(-1) }]));
/** Minutes between two vehicles: at one stop, and to others nearby. */
const change = new Map(table("transfers").map(([a, b, , s]) => [`${a} ${b}`, Number(s) * 1000]));

const walks = Map.groupBy(
  table("transfers").flatMap(([from = "", to = "", , s]) =>
    from === to ? [] : [{ from, to, s: Number(s) }],
  ),
  (w) => w.from,
);

function station(id: string): string {
  const digits = /sloid:(\d+)/.exec(id)?.[1];
  if (digits) return Number(digits) < 100_000 ? String(8_500_000 + Number(digits)) : digits;
  const n = /\d+/.exec(id)?.[0] ?? "";
  return n.length >= 7 ? n.slice(0, 7) : id;
}

/** A day's trips by their number in the file, as `World::add` in ../src/world.rs reads them. */
async function load(file: string): Promise<Map<string, Trip>> {
  const day = (/(\d{4}-\d\d-\d\d)/.exec(file)?.[1] ?? "").replaceAll("-", "");
  const midnight = Date.parse(
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00+01:00`,
  );
  const trips = new Map<string, Trip>();
  let raw: string[][] = [];
  let n = -1;
  const add = () => {
    if (raw.length < 2) return;
    const gone = raw.every(
      (f) => f[7]?.includes("c") || (f[7]?.includes("A") && f[7].includes("D")),
    );
    const num = (s: string | undefined) => (s && s !== "-" ? Number(s) : undefined);
    const lates = raw.flatMap((f) => num(f[2]) ?? num(f[5]) ?? []);
    if (!gone && !lates.length) return;
    let late = lates[0] ?? 0;
    let last = Number.NEGATIVE_INFINITY;
    trips.set(
      `${day}-${n}`,
      raw.map((f): Call => {
        const at = (a: string | undefined, b: string | undefined) =>
          midnight + (num(a) ?? num(b) ?? 0) * MIN;
        const [arr, dep] = [at(f[1], f[4]), at(f[4], f[1])];
        late = num(f[2]) ?? late;
        const realArr = Math.max(arr + late * 1000, last);
        late = num(f[5]) ?? late;
        const realDep = Math.max(dep + late * 1000, realArr, dep - MIN);
        last = realDep;
        const off = gone || f[7]?.includes("c");
        return {
          stop: station(f[0] ?? ""),
          arr,
          dep,
          realArr: off || f[7]?.includes("A") ? NEVER : realArr,
          realDep: off || f[7]?.includes("D") ? NEVER : realDep,
          noArr: num(f[2]) === undefined || f[3] === "N",
          noDep: num(f[5]) === undefined || f[6] === "N",
        };
      }),
    );
  };
  const input = file.endsWith(".zst")
    ? spawn("zstd", ["-dcq", file]).stdout
    : spawn("cat", [file]).stdout;
  for await (const line of createInterface({ input })) {
    const f = line.split("\t");
    if (f[0] === "T") {
      add();
      raw = [];
      n++;
    } else if (f[0] !== "S" && !f[7]?.includes("p") && (f[1] !== "-" || f[4] !== "-")) raw.push(f);
  }
  add();
  return trips;
}

let world = new Map<string, Trip>();

interface Ride {
  trip: Trip;
  on: number;
  off: number;
}

/** The rides of a connection, by what is in the day's file. */
function ridesOf(it: MotisItinerary): Ride[] {
  return it.legs.flatMap((l): Ride[] => {
    if (typeof l.tripId !== "string") return [];
    const id = l.tripId.slice(l.tripId.lastIndexOf("_") + 1);
    const trip = world.get(id);
    if (!trip) throw new Error(`no trip ${l.tripId}`);
    const [dep, arr] = [
      Date.parse(l.scheduledStartTime ?? ""),
      Date.parse(l.scheduledEndTime ?? ""),
    ];
    const name = (s?: string) => (s ?? "").slice((s ?? "").indexOf("_") + 1);
    const on = trip.findIndex((c) => c.stop === name(l.from.stopId) && c.dep === dep);
    const off = trip.findIndex((c, i) => i > on && c.stop === name(l.to.stopId) && c.arr === arr);
    if (on < 0 || off < 0)
      throw new Error(`no such ride: ${l.tripId} ${l.from.stopId} ${l.to.stopId}`);
    return [{ trip, on, off }];
  });
}

const call = (r: Ride, end: "on" | "off") => r.trip[r[end]] as Call;
/** MOTIS makes one walk of several, up to 20 minutes (`max_footpath_length`): all stops one gets to like that. */
const reached = new Map<string, Map<string, number>>();
function onFoot(from: string): Map<string, number> {
  const known = reached.get(from);
  if (known) return known;
  const best = new Map([[from, 0]]);
  for (const todo = [from]; todo.length; ) {
    const at = todo.shift() as string;
    for (const w of walks.get(at) ?? []) {
      const s = (best.get(at) ?? 0) + w.s;
      if (s > 1200 || s >= (best.get(w.to) ?? NEVER)) continue;
      best.set(w.to, s);
      todo.push(w.to);
    }
  }
  reached.set(from, best);
  return best;
}
const between = (a: string, b: string) =>
  a === b ? (change.get(`${a} ${a}`) ?? 2 * MIN) : (onFoot(a).get(b) ?? NEVER) * 1000;
const goes = (r: Ride) => call(r, "on").realDep < NEVER && call(r, "off").realArr < NEVER;

/**
 * When one hears that this ride isn't possible: before the first stretch on which the vehicle doesn't run, as in ../src/world.rs. Who
 * has only the app hears it never: they wait, or sit in it where it ends.
 */
function told({ trip, on, off }: Ride): number {
  if (KNOWS === "app")
    return (trip[on] as Call).realDep === NEVER ? (trip[on] as Call).dep + OVERDUE : NEVER;
  const runs = (i: number) =>
    (trip[i] as Call).realDep < NEVER && (trip[i + 1] as Call).realArr < NEVER;
  let first = (trip[on] as Call).realDep === NEVER ? on : off - 1;
  // (the stretch into the first stop that isn't served any more)
  while (first > on && !runs(first - 1)) first--;
  while (first <= on && first > 0 && !runs(first - 1)) first--;
  return (trip[first] as Call).dep - NOTICE;
}

/** How late a vehicle is as far as one can know at `now` who stands at `stop`, NEVER if this ride of it is known not to be. */
function lateAt(r: Ride, now: number, stop: string): number {
  const isHere = call(r, "on").stop === stop;
  if (KNOWS !== "all" && !isHere) return 0;
  if (!goes(r) && now >= told(r)) return NEVER;
  if (KNOWS === "app")
    return call(r, "on").realDep > now ? Math.max(0, now - call(r, "on").dep) : 0;
  let late = 0;
  for (const c of r.trip) {
    if (c.realArr <= now) late = c.realArr - c.arr;
    if (c.realDep <= now) late = c.realDep - c.dep;
  }
  // (overdue where one stands)
  return Math.max(late, call(r, "on").realDep > now ? now - call(r, "on").dep : late);
}

const query = (time: number, arriveBy: boolean, from: string, to: string, n: number) => {
  const at = (s: string) => `${place.get(s)?.lat},${place.get(s)?.lon}`;
  return new URLSearchParams({
    fromPlace: at(from),
    toPlace: at(to),
    time: new Date(time).toISOString(),
    numItineraries: String(n),
    maxItineraries: String(n),
    directModes: "",
    useRoutedTransfers: "true",
    ...(arriveBy ? { arriveBy: "true" } : {}),
  });
};
/** The stops around, as the service has them. */
const here = (stop: string): PlanOffset[] => [
  { stopId: `real_${stop}`, duration: 0, mode: "WALK" },
  ...(walks.get(stop) ?? []).map(
    (w): PlanOffset => ({ stopId: `real_${w.to}`, duration: w.s, mode: "WALK" }),
  ),
];

/** The chance MOTIS gave to be there earlier than one really was: "there by" with a chance of p was true if this is less than p. */
const chanceBefore = (said: ArrivalChances | undefined, at: number) =>
  said?.arrivals.length
    ? said.arrivals.reduce((sum, a) => sum + (Date.parse(a.time) < at ? a.chance : 0), 0).toFixed(5)
    : "";

const trace = process.env.TRACE ? (text: string) => console.error(text) : () => {};
const clock = (t: number) =>
  t === NEVER ? "never" : new Date(t + 60 * MIN).toISOString().slice(11, 19);

/** Whether all of it is on the days around this one (MOTIS looks further where hardly anything runs). */
const isNear = (it: MotisItinerary) =>
  it.legs.every((l) => !l.tripId || world.has(l.tripId.slice(l.tripId.lastIndexOf("_") + 1)));

/** Who has to change the plan takes the way on with the least arrival to expect by the service's chances, not the first one. */
const ASKS_APP = process.env.TRAVELLER === "app";
const LEVELS = 2;

async function expectedArrivals(its: MotisItinerary[], from: string, to: string, now: number) {
  const of = chancesOf(its, {
    query: query(now, false, from, to, 5),
    fromOffsets: here(from),
    toOffsets: here(to),
  });
  let said: ArrivalChances[] | undefined;
  if (of)
    await askForChances(of, now, async (q, question) => {
      said = await motis.strategy(q, question, of.fromOffsets, of.toOffsets);
      return said;
    });
  let i = 0;
  return its.map((_, k) => {
    const x = of?.trips[k]?.ask ? said?.[i++] : undefined;
    if (!x?.arrivals.length || !of) return undefined;
    const late = x.never * (of.until + 60 * MIN);
    return x.arrivals.reduce((sum, a) => sum + a.chance * Date.parse(a.time), late);
  });
}

/**
 * What gets there first from here, by what one can see at `now`. Where a later change looks too short, one goes there
 * nevertheless if what leaves after it is still the quickest way (`deeper`).
 */
async function lookAgain(
  stop: string,
  now: number,
  ready: number,
  to: string,
  /** Who came here with a vehicle has to change: not aboard the next one from here before that. */
  changed = ready,
  deeper = LEVELS,
  /** Where one stands now. */
  standing = stop,
): Promise<{ rides: Ride[]; at: number } | undefined> {
  if (stop === to) return { rides: [], at: ready };
  const { itineraries } = await motis.plan(
    // (what should have left may still come, which the app doesn't say)
    query(KNOWS === "app" ? ready : ready - OVERDUE, false, stop, to, 8),
    here(stop),
    here(to),
  );
  let best: { rides: Ride[]; at: number } | undefined;
  const works: { it: MotisItinerary; rides: Ride[]; at: number }[] = [];
  const stuck: { rides: Ride[]; at: number; where: string }[] = [];
  for (const it of itineraries.filter(isNear)) {
    const rides = ridesOf(it);
    let [at, where] = [ready, stop];
    for (const [i, r] of rides.entries()) {
      const late = lateAt(r, now, standing);
      const there =
        i === 0 && where === call(r, "on").stop
          ? Math.max(at, changed)
          : at + between(where, call(r, "on").stop);
      // (gone, or not to be caught as it looks now)
      if (late === NEVER || call(r, "on").dep + late < there || call(r, "on").realDep < now) {
        if (i > 0) stuck.push({ rides: rides.slice(0, i), at, where });
        at = NEVER;
        break;
      }
      [at, where] = [call(r, "off").arr + late, call(r, "off").stop];
    }
    if (at < NEVER && where !== to) at += between(where, to);
    if (rides.length && at < NEVER) works.push({ it, rides, at });
    if (rides.length && at < (best?.at ?? NEVER)) best = { rides, at };
  }
  if (ASKS_APP && deeper === LEVELS && works.length > 1) {
    const expected = await expectedArrivals(
      works.map((w) => w.it),
      stop,
      to,
      ready,
    );
    // (what has left on paper has no chances: as it looks now)
    const rated = works.map((w, i) => ({ ...w, at: Math.max(w.at, expected[i] ?? w.at) }));
    best = rated.reduce((a, b) => (b.at < a.at ? b : a));
  }
  if (deeper) {
    const seen = new Map<string, (typeof stuck)[number]>();
    for (const s of stuck)
      if (s.at < (seen.get(s.where)?.at ?? best?.at ?? NEVER)) seen.set(s.where, s);
    for (const s of [...seen.values()].sort((x, y) => x.at - y.at).slice(0, 4)) {
      const change = s.at + between(s.where, s.where);
      const on = await lookAgain(s.where, now, s.at, to, change, deeper - 1, standing);
      if (on && on.at < (best?.at ?? NEVER)) best = { rides: [...s.rides, ...on.rides], at: on.at };
    }
  }
  return best;
}

/** When one gets there with this connection as long as it works out, and what one finds after that. */
async function follow(it: MotisItinerary, from: string, to: string, start: number) {
  let rides = ridesOf(it);
  // where one is, since when, and from when on one can be aboard of something that leaves there
  let [stop, ready, changed, again, unseen] = [from, start, start, 0, 0];
  const giveUp = start + GIVE_UP;
  /** The vehicles that should have left from here and may still come, with the rides after them. */
  let hoped: Ride[][] = [];
  /** It is there, or one has decided to wait for it. */
  let waited: Ride | undefined;
  const move = (to: string, at: number, change: number) => {
    if (to !== stop) hoped = [];
    [stop, ready, changed] = [to, at, change];
  };
  const leaves = (some: Ride[]) => call(some[0] as Ride, "on").realDep;
  for (; rides.length; ) {
    const r = rides[0] as Ride;
    const on = call(r, "on");
    // (what is said of the trip hangs on a time that nobody reported)
    if (on.noDep && on.realDep < NEVER) unseen++;
    const there = stop === on.stop ? changed : ready + between(stop, on.stop);
    const known = goes(r) ? NEVER : told(r);
    const cancelled = on.realDep === NEVER || known <= Math.max(ready, on.realDep);
    const missed = !cancelled && on.realDep < there;
    // (who knows how late it is waits for the first one)
    const overdue =
      !cancelled &&
      !missed &&
      r !== waited &&
      (again > 0 || KNOWS !== "all") &&
      on.realDep > Math.max(ready, on.dep + OVERDUE);
    let now: number;
    if (!cancelled && !missed && !overdue) {
      // (it ends before one is there, which nobody knew: out at the last stop it serves)
      const off = goes(r)
        ? r.off
        : r.trip.findLastIndex((c, k) => k > r.on && k < r.off && c.realArr < NEVER);
      const left = off < 0 ? on : (r.trip[off] as Call);
      trace(
        `    ${clock(on.realDep)} (${clock(on.dep)}) ${on.stop} - ${clock(left.realArr)} (${clock(left.arr)}) ${left.stop}${off === r.off ? "" : ", where it ends"}`,
      );
      hoped = [];
      if (off < 0) {
        // (not even the next one: still where one got on)
        move(on.stop, on.realDep, on.realDep);
      } else {
        if (left.noArr) unseen++;
        move(left.stop, left.realArr, left.realArr + between(left.stop, left.stop));
      }
      if (off === r.off) {
        rides = rides.slice(1);
        continue;
      }
      // (who hears it nowhere is where it ended)
      now = known === NEVER ? ready : Math.max(ready, known);
    } else {
      // (what is said only at its stop one hears there)
      const hears = KNOWS === "all" ? ready : there;
      now = cancelled ? Math.max(hears, known) : missed ? there : Math.max(there, on.dep + OVERDUE);
      // (they set off at once; who has walked over is there, and the time to change is over)
      if (missed || (stop !== on.stop && now >= there)) move(on.stop, there, there);
      if (overdue) hoped.push(rides);
      trace(
        `    ${clock(now)} at ${stop}: ${cancelled ? "cancelled" : missed ? "missed" : "overdue"} the ${clock(on.dep)}`,
      );
    }
    if (stop === to) return { at: ready, again, unseen };
    now = Math.max(now, ready);
    changed = Math.max(now, changed);
    /** The first one that comes after all until then: one sees it. */
    const comes = (until: number) =>
      hoped
        .filter((some) => leaves(some) >= changed && leaves(some) <= until)
        .sort((a, b) => leaves(a) - leaves(b))[0];
    let found = (await lookAgain(stop, now, now, to, changed))?.rides;
    let came: Ride[] | undefined;
    while (!found && !came && now < giveUp) {
      came = comes(now + 60 * MIN);
      if (came) break;
      now += 60 * MIN;
      found = (await lookAgain(stop, now, now, to, Math.max(now, changed)))?.rides;
    }
    if (found?.[0] && KNOWS === "app") {
      // (until the other one comes, or one asks again, or walks over to it)
      const next = call(found[0], "on");
      if (next.stop === stop) came = comes(Math.min(next.realDep, next.dep + OVERDUE));
    }
    if ((!found && !came) || ++again > 30) return { at: NEVER, again, unseen };
    if (!came && found?.[0]?.trip === r.trip && on.realDep < NEVER && on.realDep >= changed)
      // the late one is still the best: wait for it
      came = rides;
    if (came) {
      [rides, waited] = [came, came[0]];
      continue;
    }
    ready = now;
    changed = Math.max(now, changed);
    rides = found as Ride[];
  }
  return { at: stop === to ? ready : ready + between(stop, to), again, unseen };
}

/** The same dice as ../src/main.rs has (SplitMix64). */
function dice(start: bigint) {
  let state = start;
  const mask = (1n << 64n) - 1n;
  return (n: number) => {
    state = (state + 0x9e3779b97f4a7c15n) & mask;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
    return Number((z ^ (z >> 31n)) % BigInt(n));
  };
}

function kilometres(a: string, b: string): number {
  const [p, q] = [place.get(a), place.get(b)];
  const [x, y] = [Number(p?.lat) - Number(q?.lat), Number(p?.lon) - Number(q?.lon)];
  return Math.hypot(x * 111.2, y * 111.2 * Math.cos((Number(p?.lat) * Math.PI) / 180));
}

console.log(
  "day\tquestion\tby\tasked\ttrip\trecommended\trides\tleaves\tplanned\tlikely\tsure\tin_time\tguessed\tthere\tagain\tunseen\tbefore\tsaid",
);
const loaded = new Map<string, Map<string, Trip>>();
for (const file of files) {
  const day = /(\d{4}-\d\d-\d\d)/.exec(file)?.[1] ?? "";
  // (yesterday's still run in the morning, and who misses the last one goes on tomorrow; a Swiss day takes 700 MB)
  const near = (country === "ch" ? [0, 1] : [-1, 0, 1, 2])
    .map((d) => new Date(Date.parse(day) + d * 24 * 60 * MIN).toISOString().slice(0, 10))
    .map((d) => file.replace(day, d))
    .filter(existsSync);
  for (const f of loaded.keys()) if (!near.includes(f)) loaded.delete(f);
  for (const f of near) if (!loaded.has(f)) loaded.set(f, await load(f));
  world = new Map(near.flatMap((f) => [...(loaded.get(f) ?? [])]));
  const today = loaded.get(file) ?? new Map<string, Trip>();
  const all = [...today.values()].filter((t) => t[0] && place.has(t[0].stop));
  const roll = dice(BigInt(seed) ^ (BigInt(day.replaceAll("-", "")) << 20n));
  const midnight = Date.parse(`${day}T00:00:00+01:00`);
  let [asked, direct] = [0, 0];
  const total = Number(perDay);
  for (let tries = 0; asked < total && tries < total * 100; tries++) {
    const stops = [0, 1].map((off) => {
      const trip = all[roll(all.length)] as Trip;
      return (trip[roll(trip.length - 1) + off] as Call).stop;
    });
    const [from = "", to = ""] = stops;
    const start = midnight + (360 + roll(900)) * MIN;
    const arriveBy = asked % 3 === 2;
    if (from === to || !place.has(from) || !place.has(to) || change.has(`${from} ${to}`)) continue;
    if (country === "ch" && !(kilometres(from, to) > 5 && kilometres(from, to) < 150)) continue;
    // (to be there by a time in the same part of the day)
    const time = arriveBy ? start + 4 * 60 * MIN : start;
    const q = query(time, arriveBy, from, to, 5);
    const { itineraries } = await motis.plan(q, here(from), here(to));
    // (with the time one waits for it)
    const quickest =
      Math.min(
        ...itineraries.map((it) =>
          arriveBy ? time - Date.parse(it.startTime) : Date.parse(it.endTime) - time,
        ),
      ) / MIN;
    if (
      !itineraries.length ||
      !itineraries.every(isNear) ||
      quickest > (country === "de" ? 360 : 480)
    )
      continue;
    if (country === "de" && quickest < 60) continue;
    // (few without a change, as in the replay)
    const straight = itineraries.every((it) => ridesOf(it).length < 2);
    if (straight && direct * 10 >= total) continue;
    direct += straight ? 1 : 0;
    const id = asked++;
    if (process.env.ONLY && !process.env.ONLY.split(",").includes(String(id))) continue;
    // the service suggests one on every first page
    const suggested = itineraries.map((it, i) => ({ ...it, recommended: i === 0 }));
    const of = chancesOf(suggested, {
      query: q,
      fromOffsets: here(from),
      toOffsets: here(to),
      deadline: arriveBy ? time : undefined,
    });
    let found: ArrivalChances[] | undefined;
    const chances =
      of &&
      (await askForChances(of, start, async (query, question) => {
        found = await motis.strategy(query, question, of.fromOffsets, of.toOffsets);
        return found;
      }));
    const arrivals = new Map(
      of?.trips.filter((t) => t.ask).map((t, i) => [of.trips.indexOf(t), found?.[i]]),
    );
    for (const [i, it] of itineraries.entries()) {
      const leaves = Date.parse(it.startTime);
      const c = chances?.[i];
      trace(
        `${day} ${id}.${i} ${from} to ${to}, ${arriveBy ? "by" : "from"} ${clock(time)}: ${clock(leaves)} - ${clock(Date.parse(it.endTime))}, half ${clock(Date.parse(c?.chances?.likely ?? "") || NEVER)}, sure ${clock(Date.parse(c?.chances?.sure ?? "") || NEVER)} ${c?.chances?.inTime ?? ""}${c?.recommended ? " recommended" : ""}`,
      );
      const { at, again, unseen } = await follow(it, from, to, leaves);
      trace(`  there at ${clock(at)}`);
      const m = (t: number | string | undefined) => {
        const ms = typeof t === "string" ? Date.parse(t) : (t ?? Number.NaN);
        return ms === NEVER ? "never" : Number.isNaN(ms) ? "" : ((ms - midnight) / MIN).toFixed(2);
      };
      console.log(
        [
          day,
          id,
          arriveBy ? "arrive" : "leave",
          m(time),
          i,
          c?.recommended ? 1 : 0,
          ridesOf(it).length,
          m(leaves),
          m(it.endTime),
          m(c?.chances?.likely),
          m(c?.chances?.sure),
          c?.chances?.inTime ?? "",
          c?.chances?.guessed ? 1 : 0,
          m(at),
          again,
          unseen,
          chanceBefore(arrivals.get(i), at),
          (arrivals.get(i)?.arrivals ?? [])
            .map((a) => `${m(a.time)}:${a.chance.toPrecision(3)}`)
            .join(" "),
        ].join("\t"),
      );
    }
  }
  console.error(`${day}: ${asked} questions`);
}
