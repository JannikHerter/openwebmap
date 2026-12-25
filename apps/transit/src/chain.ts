import {
  COSTLY_LOSS_MIN,
  chanceOf,
  changesOf,
  compact,
  type IfMissed,
  lateChance,
  MAX_LOSS_MIN,
  MIN_CHANCE,
  RISKY_MIN,
  stranded,
  UNKNOWN_LOSS_MIN,
  weigh,
  withoutPointlessChanges,
} from "./changes.ts";
import type { LatLon } from "./geo.ts";
import { LONG_WALK_S, pageOf } from "./longwalks.ts";
import { MotisError, type MotisItinerary, type MotisLeg, type MotisPlan } from "./motis.ts";
import { PlanError, parsePlace } from "./plan.ts";

/**
 * Public transport with stops on the way: "to the doctor's, stay an hour, then to the shop". One
 * plan (plan.ts) per section between two stops, each asked for from the time the one before it
 * leaves to go on, and backwards from the destination for "arrive by". A section's list of
 * connections serves all connections of the one before it, so the work grows with the stops, not
 * with the combinations. docs/data-sources/transit.md, "Stops on the way".
 */

/** Stops between the start and the destination: each is a plan more. */
export const MAX_STOPS = 4;
/** Plans for one trip with stops, with those for what missed changes cost. */
const MAX_PLANS = 14;
/** Trips in one answer: each brings the shapes of all its sections. More are a page away. */
const MAX_TRIPS = 8;
/**
 * How far a section's plan looks beyond the last connection of the one before it. MOTIS goes on
 * until it has the five asked for; in a city more of them only make a long list of trips.
 */
const WINDOW_S = 900;
/** The longest a section's plan looks ahead for the connections of the one before it. */
const MAX_WINDOW_S = 4 * 3600;
/** Not after this long: what missed changes do to the rest of the trip. The apps wait 30 s. */
const RISK_UNTIL_MS = 12_000;
export const MAX_CHAIN_MS = 25_000;
/** The longest stay (visits.ts of the web app has the same). */
const MAX_STAY_MIN = 24 * 60;

const MIN = 60_000;
const ms = (iso: string) => Date.parse(iso);
const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");
const floorMin = (at: number) => Math.floor(at / MIN) * MIN;
const ceilMin = (at: number) => Math.ceil(at / MIN) * MIN;

/** What happens at a place of the trip; nothing at its start and destination. */
interface Visit {
  stay: number;
  /** Not leaving before, and to be there by (epoch ms). */
  after: number;
  by: number;
}
const PASSED: Visit = {
  stay: 0,
  after: Number.NEGATIVE_INFINITY,
  by: Number.POSITIVE_INFINITY,
};

export interface Trip {
  points: LatLon[];
  /** One per point. */
  visits: Visit[];
}

/** A plan only to see what runs: nobody asks what happens when one misses that too. */
const PLAIN = { missedChanges: "false" };

/** The parameters only this service knows, in the format of the apps' links. */
const STOP_PARAMS = ["stops", "stay", "after", "by"];

/**
 * The trip of a request with `stops` ("lat,lon;lat,lon"), and what is at them, by their number:
 * `stay=1-45,2-30` (minutes), `after=1-2026-12-28T10:00Z`, `by=…`. Undefined without stops.
 */
export function tripOf(params: URLSearchParams): Trip | undefined {
  const stops = params.get("stops");
  if (!stops) return undefined;
  const places = [params.get("fromPlace"), ...stops.split(";"), params.get("toPlace")];
  if (places.length - 2 > MAX_STOPS) throw new PlanError(422, `at most ${MAX_STOPS} stops`);
  const points = places.map(parsePlace);
  if (!points.every((p) => p !== undefined))
    throw new PlanError(400, "fromPlace, stops and toPlace must be coordinates");
  const at = (key: string, i: number, read: (text: string) => number, none: number) => {
    const part = params
      .get(key)
      ?.split(",")
      .find((p) => p.startsWith(`${i}-`));
    if (part === undefined) return none;
    const value = read(part.slice(part.indexOf("-") + 1));
    if (!Number.isFinite(value)) throw new PlanError(400, `invalid ${key}`);
    return value;
  };
  const visits = points.map((_, i) => {
    if (i === 0 || i === points.length - 1) return PASSED;
    const stay = at("stay", i, Number, 0);
    if (stay < 0 || stay > MAX_STAY_MIN) throw new PlanError(400, "invalid stay");
    return {
      stay: Math.round(stay) * MIN,
      after: at("after", i, ms, PASSED.after),
      by: at("by", i, ms, PASSED.by),
    };
  });
  return { points, visits };
}

/** How one section is travelled: by a connection, at its time, or on foot, at any time. */
interface Pick {
  way: "ride" | "walk" | "none";
  it?: MotisItinerary;
  /** How long it takes. (On another page a walk has no time before a ride gives it one.) */
  lasts: number;
  from: number;
  to: number;
}

/** What is known of a section: its connections, those of a page or more. */
interface Section {
  rides: Pick[];
  /** Without connections: on foot, or nothing (then how long a car takes, if that is known). */
  other?: Pick;
  /** With connections: the way on foot, for who would only wait for them. */
  walk?: Pick;
  /** The departures (arrivals, when planned backwards) between which `rides` has all. */
  from: number;
  to: number;
  earlier?: string | undefined;
  later?: string | undefined;
  /** Its walks to and from the stops may take 45 min: there is nothing else. */
  long: boolean;
  arriveBy: boolean;
}

/** The first sections of a trip (the last ones when planned backwards), and when it goes on. */
interface Part {
  picks: Pick[];
  /** When the next section can start, or has to end. */
  next: number;
  transfers: number;
  /** After the times to be there by. */
  late: number;
}

export interface ChainDeps {
  /** One plan for `params` as for a trip without stops, in the line like anyone's (server.ts). */
  plan: (params: URLSearchParams, signal: AbortSignal) => Promise<MotisPlan>;
  /** Seconds by car: how the trip goes on after a section without a connection. */
  driveS: (from: LatLon, to: LatLon, signal: AbortSignal) => Promise<number | undefined>;
  now?: () => number;
}

/** One section of an answered trip: that many of its legs. */
export interface ChainSection {
  legs: number;
  startTime: string;
  endTime: string;
  /** Minutes asked to stay at the stop it leads to. */
  stayMin?: number;
  /** There is no connection. The times are those of a car, or none are known (no time passes). */
  missing?: true;
}

/** Keeps those that no other beats. `better`: at least as good in everything. */
function best<T>(all: T[], better: (a: T, b: T) => boolean): T[] {
  return all.filter(
    (b, i) => !all.some((a, j) => i !== j && better(a, b) && (!better(b, a) || j < i)),
  );
}

export async function planChain(
  deps: ChainDeps,
  params: URLSearchParams,
  trip: Trip,
  signal: AbortSignal,
): Promise<MotisPlan> {
  const now = deps.now ?? Date.now;
  const began = now();
  const { points } = trip;
  const n = points.length - 1;
  const visit = (i: number) => visits[i] ?? PASSED;
  const arriveBy = params.get("arriveBy") === "true";
  const timeParam = params.get("time");
  const time = timeParam ? ms(timeParam) : began;
  if (Number.isNaN(time)) throw new PlanError(400, "invalid time");
  const visits = arriveBy
    ? trip.visits.with(n, { ...PASSED, by: timeParam ? time : PASSED.by })
    : trip.visits;
  const cursor = cursorOf(params.get("pageCursor"), n);

  let plans = 0;
  /** Those the sections still to come need, with those of the tries forwards when it gets late. */
  const again = visits.map(({ after }, k) => (Number.isFinite(after) ? n - k : 0));
  let needed = arriveBy && !cursor ? again.reduce((sum, x) => sum + x, 2 * n) : n;
  // (and one for a section with nothing unless one walks far)
  const spare = () => plans + needed + 1 < MAX_PLANS;
  const ask = async (k: number, o: Record<string, string>): Promise<MotisPlan> => {
    signal.throwIfAborted();
    if (++plans > MAX_PLANS) throw new PlanError(504, "too much for one trip");
    const q = new URLSearchParams(params);
    for (const p of [...STOP_PARAMS, "pageCursor"]) q.delete(p);
    const [a, b] = [points[k], points[k + 1]] as [LatLon, LatLon];
    q.set("fromPlace", `${a.lat},${a.lon}`);
    q.set("toPlace", `${b.lat},${b.lon}`);
    // no shared vehicles and no car: whether a bike stands there in two hours nobody knows, and a
    // car would be left at the station
    q.set("preTransitModes", "WALK");
    q.set("postTransitModes", "WALK");
    q.set("directModes", "WALK");
    // (the apps ask for less with shared vehicles)
    q.set("maxDirectTime", "3600");
    for (const [key, value] of Object.entries(o)) q.set(key, value);
    try {
      return await deps.plan(q, signal);
    } catch (e) {
      // (a place MOTIS can't do anything with: nothing goes there)
      if (e instanceof MotisError && e.status >= 400 && e.status < 500)
        return { direct: [], itineraries: [] };
      throw e;
    }
  };

  /** The sections with nothing unless one walks far, if at all: not asked twice again. */
  const far = new Set<number>();
  const LONG = { maxPreTransitTime: `${LONG_WALK_S}`, maxPostTransitTime: `${LONG_WALK_S}` };

  /** The connections of section `k`, from `at` on (or until then), over `windowS` at least. */
  const sectionAt = async (
    k: number,
    at: number,
    backwards: boolean,
    windowS: number,
    cursor?: { page: string; long: boolean },
    more: Record<string, string> = {},
  ): Promise<Section> => {
    const o = {
      ...more,
      arriveBy: String(backwards),
      // (a page has a time of its own)
      time: iso(Number.isFinite(at) ? floorMin(at) : time),
      searchWindow: String(Math.min(MAX_WINDOW_S, Math.round(windowS))),
      ...(cursor ? { pageCursor: cursor.page } : {}),
    };
    let long = cursor?.long ?? far.has(k);
    let found = await ask(k, long ? { ...o, ...LONG } : o);
    // as the app does for a trip without stops: rather a long walk than nothing
    if (!cursor && !long && !found.itineraries.length && !walkOf(found)) {
      far.add(k);
      [found, long] = [await ask(k, { ...o, ...LONG }), true];
    }
    const walk = walkOf(found);
    const page = pageOf(found, new URLSearchParams({ arriveBy: o.arriveBy }));
    const section: Section = {
      rides: ridesOf(found),
      from: page ? page.from * 1000 : at,
      to: page ? page.to * 1000 : at,
      earlier: found.previousPageCursor,
      later: found.nextPageCursor,
      long,
      arriveBy: backwards,
    };
    // (the same rule as for a trip without stops: the walk is listed when nothing is faster)
    const steps = walk?.legs.some((l) => l.steps || l.stepsUnchecked);
    const faster = section.rides.some((r) => (r.it?.duration ?? 0) < (walk?.duration ?? 0));
    if (walk && !(steps && section.rides.length)) {
      if (faster) section.walk = onFoot(walk);
      else [section.rides, section.other] = [[], onFoot(walk)];
    }
    if (!section.rides.length && !section.other && !cursor) section.other = await gap(k);
    return section;
  };
  const gap = async (k: number): Promise<Pick> => {
    const [a, b] = [points[k], points[k + 1]] as [LatLon, LatLon];
    const drive = await deps.driveS(a, b, signal).catch(() => undefined);
    signal.throwIfAborted();
    return moved({ way: "none", lasts: ceilMin((drive ?? 0) * 1000), from: 0, to: 0 }, 0);
  };
  /** The next page of a section: later departures, or earlier arrivals. */
  const extend = async (k: number, s: Section, o?: Record<string, string>): Promise<boolean> => {
    const page = s.arriveBy ? s.earlier : s.later;
    if (!page) return false;
    const more = await sectionAt(k, s.from, s.arriveBy, 3600, { page, long: s.long }, o);
    s.rides.push(...more.rides);
    if (s.arriveBy) [s.from, s.earlier] = [Math.min(s.from, more.from), more.earlier];
    else [s.to, s.later] = [Math.max(s.to, more.to), more.later];
    return true;
  };

  /** By departures, for the sections planned forwards: also what a missed one's successors are. */
  const known = new Map<number, Section>();
  /** The section that has the pages: its connections decide when the trip goes. */
  let paged: { k: number; section: Section } | undefined;
  /** The arrival can't be kept: other times of the same trip are no pages of it. */
  let isLate = false;

  /** The section `k`, for the parts before it (after it, backwards) that go on at different times. */
  const sectionFor = async (k: number, parts: Part[], backwards: boolean): Promise<Section> => {
    const times = parts.map((p) => p.next);
    const [first, last] = [Math.min(...times), Math.max(...times)];
    needed--;
    if (cursor && !paged) {
      // before the section with the pages there is no connection, only walks (or nothing)
      if (cursor.k === k) {
        const s = await sectionAt(k, backwards ? last : first, backwards, WINDOW_S, cursor);
        paged = { k, section: s };
        return s;
      }
      const walk = walkOf(await ask(k, { preTransitModes: "", postTransitModes: "" }));
      const other = walk ? onFoot(walk) : await gap(k);
      return { rides: [], other, from: 0, to: 0, long: false, arriveBy: backwards };
    }
    const s = await sectionAt(
      k,
      backwards ? last : first,
      backwards,
      // (the window is for the last of them too)
      WINDOW_S + (last - first) / 1000,
    );
    if (s.rides.length && !paged && !isLate) paged = { k, section: s };
    if (!s.rides.length) return s;
    const reaches = () =>
      backwards ? s.rides.some((r) => r.to <= first) : s.rides.some((r) => r.from >= last);
    for (let pages = 0; pages < 2 && Number.isFinite(last - first) && !reaches(); pages++)
      if (!spare() || !(await extend(k, s))) break;
    return s;
  };
  /**
   * What a part of a trip can go on with in section `k`: those of `rides` it reaches. Or on foot, when
   * one is there before the first of them leaves (backwards: leaves after the last of them is there).
   */
  const choices = (k: number, section: Section, part: Part, rides: Pick[], back: boolean) => {
    const { other, walk } = section;
    const isPaged = paged?.section === section;
    const onFoot = other ?? walk;
    // (the way from the start, or to the end, is all its connections: one can walk it at any time)
    if (!onFoot || (isPaged && (cursor || k === (back ? n - 1 : 0)))) return rides;
    const [from, to] = back
      ? [part.next - onFoot.lasts, part.next]
      : [part.next, part.next + onFoot.lasts];
    // (a ride that is late is no reason not to walk when that isn't)
    const { by } = visit(k + 1);
    const goes = (r: Pick) => (back ? r.to > from : r.from < to && (r.to <= by || to > by));
    if (!other && rides.some(goes)) return rides;
    // only walks up to here then: the pages are those of a later section
    if (isPaged) paged = undefined;
    return [moved(onFoot, from)];
  };

  /** All that is as good as it gets from point `lo` at `at` to point `n`. */
  const forwards = async (lo: number, at: number): Promise<Part[]> => {
    let parts: Part[] = [{ picks: [], next: at, transfers: 0, late: 0 }];
    for (let k = lo; k < n && parts.length; k++) {
      const section = await sectionFor(k, parts, false);
      known.set(k, section);
      const { stay, after, by } = visit(k + 1);
      const go = (part: Part, pick: Pick): Part => ({
        picks: [...part.picks, pick],
        next: k + 1 < n ? Math.max(pick.to + stay, after) : pick.to,
        transfers: part.transfers + (pick.it?.transfers ?? 0),
        late: part.late + Math.max(0, pick.to - by),
      });
      parts = best(
        parts.flatMap((part) => {
          const rides = section.rides.filter((r) => r.from >= floorMin(part.next));
          return choices(k, section, part, rides, false).map((r) => go(part, r));
        }),
        (a, b) =>
          a.next <= b.next &&
          a.transfers <= b.transfers &&
          a.late <= b.late &&
          startOf(a.picks) >= startOf(b.picks),
      );
    }
    return parts;
  };

  /** All that is as good as it gets to be at the destination at `at`. */
  const backwards = async (at: number): Promise<Part[]> => {
    let parts: Part[] = [{ picks: [], next: at, transfers: 0, late: 0 }];
    for (let k = n - 1; k >= 0 && parts.length; k--) {
      const section = await sectionFor(k, parts, true);
      const { stay, after, by } = visit(k);
      const go = (part: Part, pick: Pick): Part => ({
        picks: [pick, ...part.picks],
        next: k > 0 ? Math.min(pick.from - stay, by) : pick.from,
        transfers: part.transfers + (pick.it?.transfers ?? 0),
        late: part.late,
      });
      const fits = parts.flatMap((part) => {
        const rides = section.rides.filter((r) => r.to <= part.next);
        return choices(k, section, part, rides, true)
          .filter((p) => p.from >= after)
          .map((p) => go(part, p));
      });
      if (!fits.length && Number.isFinite(after) && !cursor) {
        // nothing leaves late enough and is there in time: then it is there late, not nowhere
        [isLate, paged] = [true, undefined];
        const late = await forwards(k, after);
        parts = late.map((part) => ({ ...part, next: Math.min(after - stay, by) }));
        continue;
      }
      needed -= again[k] ?? 0;
      parts = best(
        fits,
        (a, b) =>
          a.next >= b.next &&
          a.transfers <= b.transfers &&
          a.late <= b.late &&
          endOf(a.picks) <= endOf(b.picks),
      );
    }
    return parts;
  };

  const anyTime = cursor !== undefined;
  /** Which of too many trips to keep: the last ones, or the first. */
  let back = cursor ? cursor.page.startsWith("EARLIER") : arriveBy;
  let parts = arriveBy
    ? await backwards(anyTime ? Number.POSITIVE_INFINITY : time)
    : await forwards(0, anyTime ? Number.NEGATIVE_INFINITY : floorMin(time));
  let trips = parts.map((p) => settled(p.picks, visits, arriveBy));
  if (arriveBy && !anyTime && time > began) {
    // one that had to leave before now is none: then the soonest, and it is late
    trips = trips.filter(([first]) => first && first.from >= floorMin(began));
    if (!trips.length) {
      [isLate, paged, back] = [true, undefined, false];
      needed = n;
      parts = await forwards(0, floorMin(began));
      trips = parts.map((p) => settled(p.picks, visits, false));
    }
  }
  // (nothing goes anywhere: "no route")
  trips = trips
    .filter((picks) => picks.some((p) => p.way !== "none"))
    .sort((a, b) => startOf(a) - startOf(b) || endOf(a) - endOf(b));
  const pages = paged as { k: number; section: Section } | undefined;
  if (trips.length > MAX_TRIPS) {
    // the ones farthest from the time asked for go to the next page (MOTIS' cursors are minutes)
    trips = back ? trips.slice(-MAX_TRIPS) : trips.slice(0, MAX_TRIPS);
    const edge = (back ? trips[0] : trips.at(-1))?.[pages?.k ?? 0];
    if (pages && edge) {
      const at = Math.floor((pages.section.arriveBy ? edge.to : edge.from) / 1000);
      if (back) pages.section.earlier = `EARLIER|${at}`;
      else pages.section.later = `LATER|${at + 60}`;
    }
  }

  const losses =
    params.get("missedChanges") === "true"
      ? await risks(trips, {
          visits,
          known,
          extend: (k, s) => extend(k, s, PLAIN),
          sectionFrom: (k, at, windowS) => sectionAt(k, at, false, windowS, undefined, PLAIN),
          inTime: () => now() - began < RISK_UNTIL_MS && plans < MAX_PLANS,
          signal,
        })
      : undefined;
  const answered = trips.map((picks) => answer(picks, visits, losses));
  const rated = weigh(
    // (how long one is on the way: the stays are the same in all)
    answered.map((it, i) => ({ ...it, duration: travelS(trips[i] ?? []) })),
    new Map(),
    arriveBy,
  ).map((w, i) => {
    const it = answered[i] ?? w.it;
    const lossMin = losses ? lossOf(trips[i] ?? [], losses) : 0;
    const lateMin = lateOf(trips[i] ?? [], visits) / MIN;
    return { ...w, whole: it, lossMin, cost: w.cost - w.lossMin + lossMin + 4 * lateMin };
  });
  const kept = losses ? withoutPointlessChanges(rated) : rated;
  const runs = kept.filter((w) => !w.it.legs.some((l) => l.cancelled === true));
  const least = Math.min(...runs.map((w) => w.cost));
  const top = kept.length > 1 && !cursor && losses ? runs.find((w) => w.cost === least) : undefined;
  const itineraries = rated
    .filter((w) => kept.includes(w))
    .map((w) => ({ ...w.whole, ...(w === top ? { recommended: true } : {}) }));
  const page = (motis: string | undefined) =>
    pages && motis ? `${pages.k}${pages.section.long ? "l" : ""}~${motis}` : undefined;
  const [earlier, later] = [page(pages?.section.earlier), page(pages?.section.later)];
  return {
    // (also with nothing found: a service from before `stops` doesn't say it)
    stops: n - 1,
    direct: [],
    itineraries,
    ...(earlier ? { previousPageCursor: earlier } : {}),
    ...(later ? { nextPageCursor: later } : {}),
  };
}

/** `1l~LATER|1798448640`: the section the pages are of, whether with long walks, MOTIS' cursor. */
function cursorOf(text: string | null, sections: number) {
  if (!text) return undefined;
  const [, k, long, page] = /^(\d)(l?)~(.+)$/.exec(text) ?? [];
  if (!page || Number(k) >= sections) throw new PlanError(400, "invalid pageCursor");
  return { k: Number(k), long: long === "l", page };
}

const walkOf = (res: MotisPlan) =>
  res.direct?.find((d) => d.legs.length > 0 && d.legs.every((l) => l.mode === "WALK"));

const ridesOf = (res: MotisPlan): Pick[] =>
  res.itineraries.map((it) => {
    // (the time a last walk ends is rounded down, how long it takes isn't)
    const last = it.legs.at(-1);
    const walked = last ? ms(last.startTime) + last.duration * 1000 : 0;
    const [from, to] = [ms(it.startTime), ceilMin(Math.max(ms(it.endTime), walked))];
    return { way: "ride", it, lasts: to - from, from, to };
  });

/** The walk (or the missing section) at another time. */
const moved = (p: Pick, from: number): Pick => ({ ...p, from, to: from + p.lasts });
const onFoot = (it: MotisItinerary): Pick =>
  moved({ way: "walk", it, lasts: ceilMin(it.duration * 1000), from: 0, to: 0 }, 0);

/** Where a trip starts and ends as far as that is decided: by its first and last ride. */
const startOf = (picks: Pick[]) =>
  picks.find((p) => p.way === "ride")?.from ?? picks[0]?.from ?? Number.NEGATIVE_INFINITY;
const endOf = (picks: Pick[]) =>
  picks.findLast((p) => p.way === "ride")?.to ?? picks.at(-1)?.to ?? Number.POSITIVE_INFINITY;

/** Seconds on the way, waiting at the stops not counted. */
const travelS = (picks: Pick[]) => picks.reduce((sum, p) => sum + p.lasts, 0) / 1000;

const lateOf = (picks: Pick[], visits: Visit[]) =>
  picks.reduce((sum, p, k) => sum + Math.max(0, p.to - (visits[k + 1] ?? PASSED).by), 0);

/**
 * The walks before the first ride as late as they can be, those after the last one as early: a
 * trip leaves in time for its first train, and doesn't wait on the way home.
 */
function settled(picks: Pick[], visits: Visit[], backwards: boolean): Pick[] {
  const out = [...picks];
  const visit = (i: number) => visits[i] ?? PASSED;
  if (backwards) {
    const last = out.findLastIndex((p) => p.way === "ride");
    for (let k = last + 1; last >= 0 && k < out.length; k++) {
      const [before, p] = [out[k - 1], out[k]] as [Pick, Pick];
      out[k] = moved(p, Math.max(before.to + visit(k).stay, visit(k).after));
    }
    return out;
  }
  const first = out.findIndex((p) => p.way === "ride");
  for (let k = first - 1; k >= 0; k--) {
    const [p, next] = [out[k], out[k + 1]] as [Pick, Pick];
    const to = Math.min(next.from - visit(k + 1).stay, visit(k + 1).by);
    // (it may be late already: then no later still)
    out[k] = moved(p, Math.max(p.from, to - p.lasts));
  }
  return out;
}

// ---- What missed changes do to the whole trip ------------------------------------------------

/** A ride that may be missed: a change, or the first ride after a stop. */
interface Miss {
  picks: Pick[];
  /** Its section, and the ride in it. */
  k: number;
  leg: number;
  chance: number;
  /** The way on to the next stop. */
  way?: MotisItinerary | null | undefined;
  /** Where the delay is now: at the end of section `at`, then. */
  at: number;
  when: number | undefined;
  /** It costs nothing: a later stay takes the delay in. */
  caught?: true;
}

/** By the picks of a trip. */
type Losses = Map<Pick[], Miss[]>;

interface RiskDeps {
  visits: Visit[];
  known: Map<number, Section>;
  extend: (k: number, s: Section) => Promise<boolean>;
  sectionFrom: (k: number, at: number, windowS: number) => Promise<Section>;
  inTime: () => boolean;
  signal: AbortSignal;
}

const isRide = (l: MotisLeg) => !!l.tripId;

/**
 * Every change that may fail, followed to the destination: a missed train makes one late at the
 * next stop, the stay there moves, and with it the train after that. The way on inside a section
 * is known from its plan; here is what it means for the sections after it.
 */
async function risks(trips: Pick[][], o: RiskDeps): Promise<Losses> {
  const { visits, known } = o;
  const visit = (i: number) => visits[i] ?? PASSED;
  const all = trips.flatMap((picks) => missesOf(picks, visits));
  const n = visits.length - 1;
  /** The connection that is there first of those from `at` on. */
  const soonest = (k: number, at: number): Pick | undefined => {
    const s = known.get(k);
    if (!s || at < s.from) return undefined;
    return s.rides
      .filter((r) => r.from >= at)
      .reduce<Pick | undefined>((a, b) => (a && a.to <= b.to ? a : b), undefined);
  };
  for (let k = 0; k < n; k++) {
    /** From when a connection of this section is looked for, for whom. */
    const need: Array<{ miss: Miss; at: number }> = [];
    for (const miss of all) {
      const pick = miss.picks[k];
      if (!pick || miss.caught) continue;
      if (miss.k === k && miss.way === undefined && miss.at === k - 1)
        need.push({ miss, at: pick.from + MIN });
      else if (miss.at === k - 1 && miss.when !== undefined) {
        const ready = Math.max(miss.when + visit(k).stay, visit(k).after);
        if (pick.way !== "ride") [miss.at, miss.when] = [k, ready + pick.lasts];
        else if (pick.from >= ready) miss.caught = true;
        else need.push({ miss, at: ready });
      }
    }
    if (!need.length) continue;
    const times = need.map((x) => x.at);
    const lo = Math.min(...times);
    // (who is a night late has lost more than counts: not searched for)
    const hi = Math.max(...times.filter((at) => at - lo <= MAX_WINDOW_S * 1000));
    try {
      const s = known.get(k);
      if ((!s || s.from > lo) && o.inTime())
        known.set(k, await o.sectionFrom(k, lo, 3600 + (hi - lo) / 1000));
      for (let pages = 0; pages < 2 && !soonest(k, hi) && o.inTime(); pages++) {
        const list = known.get(k);
        if (!list || !(await o.extend(k, list))) break;
      }
    } catch (e) {
      // the trips are right without it: what isn't known isn't said
      if (o.signal.aborted) throw e;
      console.error(
        `${new Date().toISOString()} what missed changes do to the stops failed:`,
        e instanceof Error ? e.message : e,
      );
    }
    for (const { miss, at } of need) {
      const next = soonest(k, at);
      if (miss.k === k && miss.way === undefined) miss.way = next?.it && compact(next.it);
      [miss.at, miss.when] = [k, next?.to];
    }
  }
  const out: Losses = new Map(trips.map((picks) => [picks, []]));
  for (const miss of all) out.get(miss.picks)?.push(miss);
  return out;
}

function missesOf(picks: Pick[], visits: Visit[]): Miss[] {
  const visit = (i: number) => visits[i] ?? PASSED;
  const out: Miss[] = [];
  /** The ride before, and by when one must be at the end of its section to catch what follows. */
  let before: { ride: MotisLeg; k: number } | undefined;
  picks.forEach((pick, k) => {
    if (pick.way === "none") before = undefined;
    if (pick.way !== "ride" || !pick.it) return;
    const { legs } = pick.it;
    const first = legs.findIndex(isRide);
    if (before && first >= 0) {
      let latest = pick.from - visit(k).stay;
      for (let j = k - 1; j > before.k; j--) {
        latest -= (picks[j]?.lasts ?? 0) + visit(j).stay;
      }
      const slackMin = (latest - (picks[before.k]?.to ?? latest)) / MIN;
      const chance = lateChance(before.ride.mode, slackMin);
      if (chance >= MIN_CHANCE)
        out.push({ picks, k, leg: first, chance, at: k - 1, when: undefined });
    }
    for (const change of changesOf(pick.it)) {
      const chance = chanceOf(change);
      if (chance < MIN_CHANCE) continue;
      const looked = change.onward.ifMissed as IfMissed | undefined;
      const way = looked && (looked.itinerary ?? null);
      const when = way ? ms(way.endTime) : undefined;
      out.push({ picks, k, leg: change.ride, chance, way, at: k, when });
    }
    const ride = legs.findLast(isRide);
    if (ride) before = { ride, k };
  });
  return out;
}

/** Minutes later at the destination; undefined: not known. */
function laterMin(miss: Miss): number | undefined {
  if (miss.caught) return 0;
  if (miss.way === null) return MAX_LOSS_MIN;
  const last = miss.picks.length - 1;
  if (miss.at < last || miss.when === undefined) return undefined;
  return Math.min(
    MAX_LOSS_MIN,
    Math.max(0, (miss.when - (miss.picks[last]?.to ?? miss.when)) / MIN),
  );
}

/** The minutes the missed changes of a whole trip cost on average (as `expectedLoss`). */
const lossOf = (picks: Pick[], losses: Losses) =>
  (losses.get(picks) ?? []).reduce(
    (sum, miss) => sum + miss.chance * (laterMin(miss) ?? UNKNOWN_LOSS_MIN),
    0,
  );

// ---- The answer ------------------------------------------------------------------------------

/** The legs of a pick at its time: a walk is planned for some other. */
function legsOf({ way, it, from }: Pick): MotisLeg[] {
  if (!it) return [];
  if (way === "ride") return [...it.legs];
  const by = from - ms(it.startTime);
  const at = (time: string | undefined) => (time ? iso(ms(time) + by) : undefined);
  return it.legs.map((leg) => ({
    ...leg,
    from: { ...leg.from, departure: at(leg.startTime), scheduledDeparture: at(leg.startTime) },
    to: { ...leg.to, arrival: at(leg.endTime), scheduledArrival: at(leg.endTime) },
    startTime: iso(ms(leg.startTime) + by),
    endTime: iso(ms(leg.endTime) + by),
    scheduledStartTime: iso(ms(leg.startTime) + by),
    scheduledEndTime: iso(ms(leg.endTime) + by),
  })) as MotisLeg[];
}

/** The whole trip as one itinerary, with the sections its legs belong to. */
function answer(picks: Pick[], visits: Visit[], losses?: Losses): MotisItinerary {
  const [first, last] = [picks[0], picks.at(-1)] as [Pick, Pick];
  const parts = picks.map(legsOf);
  const whole: MotisItinerary = {
    startTime: iso(first.from),
    endTime: iso(last.to),
    duration: Math.round((last.to - first.from) / 1000),
    transfers: picks.reduce((sum, p) => sum + (p.it?.transfers ?? 0), 0),
    legs: parts.flat(),
  };
  const misses = losses?.get(picks) ?? [];
  const costs = misses.map((miss) => {
    const loss = laterMin(miss);
    return loss !== undefined && loss >= COSTLY_LOSS_MIN ? loss * miss.chance : 0;
  });
  const together = costs.reduce((sum, c) => sum + c, 0);
  const worst = Math.max(...costs);
  if (losses)
    for (const legs of parts)
      for (const [i, leg] of legs.entries())
        if (leg.ifMissed) {
          const { ifMissed: _, ...plain } = leg;
          legs.splice(i, 1, plain as MotisLeg);
        }
  misses.forEach((miss, i) => {
    const later = laterMin(miss);
    // (a first ride after a stop, and no other was found: nothing to say)
    if (miss.way === undefined) return;
    const end = miss.caught ? last.to : later === undefined ? undefined : miss.when;
    const then = miss.way === null ? null : end === undefined ? undefined : { endTime: iso(end) };
    const late = then === undefined ? undefined : stranded(whole, then);
    const cost = costs[i] ?? 0;
    const ifMissed: IfMissed = {
      risky: cost >= RISKY_MIN || (cost > 0 && together >= RISKY_MIN && cost === worst),
      ...(late ? { stranded: late } : {}),
      ...(miss.way ? { itinerary: miss.way } : {}),
      ...(then ? { endTime: then.endTime } : {}),
    };
    const legs = parts[miss.k];
    const ride = legs?.[miss.leg];
    if (legs && ride) legs.splice(miss.leg, 1, { ...ride, ifMissed });
  });
  const sections: ChainSection[] = picks.map((p, k) => ({
    legs: parts[k]?.length ?? 0,
    startTime: iso(p.from),
    endTime: iso(p.to),
    ...(visits[k + 1]?.stay ? { stayMin: (visits[k + 1] as Visit).stay / MIN } : {}),
    ...(p.way === "none" ? { missing: true } : {}),
  }));
  return { ...whole, legs: parts.flat(), sections };
}
