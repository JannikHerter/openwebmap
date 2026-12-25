import type { TransitTime } from "../state.tsx";

/**
 * When a trip is at each of its stops. A stop's visit (how long to stay, when to leave or to be
 * there) belongs to the place in the list of stops, so it moves with it. The Android app has a
 * port of this file (core/api/Visits.kt).
 */
export interface Visit {
  stayMin?: number;
  /** Not leaving before (epoch ms). */
  leaveAfter?: number;
  /** To be there by (epoch ms). */
  arriveBy?: number;
}

/** The longest stay to choose: a day. */
export const MAX_STAY_MIN = 24 * 60;

type Visits = ReadonlyArray<Visit | null | undefined>;

/** When a trip goes, and what happens at its stops (one entry per waypoint). */
export interface TripTime extends TransitTime {
  visits?: Array<Visit | null>;
  /** Seconds at each waypoint, for the router. */
  waitsS?: number[];
}

/** Whether a stop has a time on the clock: the order of the stops matters then. */
export const isFixed = (visit: Visit | null | undefined) =>
  visit?.leaveAfter !== undefined || visit?.arriveBy !== undefined;

export interface StopTime {
  arrive: number;
  leave: number;
  /** After the time to be there by, a minute or more. */
  lateS?: number;
}

/**
 * Arrival and departure at every waypoint, from the time each leg takes. `visits`: one per
 * waypoint, those of the start and the destination don't count. Without a time the trip leaves
 * `now`. A trip that has to arrive by a time leaves the start and each stop as late as it can.
 */
export function tripTimes(
  legsS: readonly number[],
  visits: Visits,
  { time, arriveBy }: TransitTime,
  now: number,
): StopTime[] {
  const stop = (i: number) => (i > 0 && i < legsS.length ? (visits[i] ?? undefined) : undefined);
  /** The latest departures that still keep the arrival. */
  const latest: number[] = [];
  let start = time ?? now;
  if (time !== undefined && arriveBy) {
    let at = time;
    for (let i = legsS.length - 1; i >= 0; i--) {
      at -= (legsS[i] ?? 0) * 1000;
      latest[i] = at;
      const visit = stop(i);
      at = Math.min(at - (visit?.stayMin ?? 0) * 60_000, visit?.arriveBy ?? at);
    }
    start = latest[0] ?? time;
  }
  const times: StopTime[] = [{ arrive: start, leave: start }];
  let at = start;
  for (const [i, legS] of legsS.entries()) {
    const arrive = at + legS * 1000;
    const visit = stop(i + 1);
    const last = i === legsS.length - 1;
    at = last
      ? arrive
      : Math.max(
          arrive + (visit?.stayMin ?? 0) * 60_000,
          visit?.leaveAfter ?? arrive,
          latest[i + 1] ?? arrive,
        );
    const by = last ? (arriveBy ? time : undefined) : visit?.arriveBy;
    times.push({ arrive, leave: at, ...lateness(arrive, by) });
  }
  return times;
}

function lateness(arrive: number, by: number | undefined): Pick<StopTime, "lateS"> {
  const lateS = by === undefined ? 0 : Math.round((arrive - by) / 1000);
  return lateS >= 60 ? { lateS } : {};
}

/** The same for a trip by public transport, from the times of the ways between its stops. */
export function sectionTimes(
  sections: ReadonlyArray<{ start: number; end: number }>,
  visits: Visits,
  { time, arriveBy }: TransitTime,
): StopTime[] {
  const start = sections[0]?.start ?? 0;
  return [
    { arrive: start, leave: start },
    ...sections.map(({ end }, k) => {
      const next = sections[k + 1];
      const by = next ? visits[k + 1]?.arriveBy : arriveBy ? time : undefined;
      return { arrive: end, leave: next?.start ?? end, ...lateness(end, by) };
    }),
  ];
}

/**
 * When a trip under way is at the stops still ahead: from here (the first one), with
 * `remainingS` left to drive. `legsS`: those of the whole route, of which `reached` stops are
 * behind. `visits`: the trip's, up to the destination's (those behind may be gone already).
 */
export function timesAhead(
  remainingS: number,
  legsS: ReadonlyArray<number | undefined>,
  visits: Visits,
  reached: number,
  now: number,
): StopTime[] {
  const later = legsS.slice(reached + 1).map((s) => s ?? 0);
  const toNext = remainingS - later.reduce((sum, s) => sum + s, 0);
  return tripTimes(
    [Math.max(0, toNext), ...later],
    [null, ...visits.slice(-later.length - 1)],
    { arriveBy: false },
    now,
  );
}

/** Seconds to stay at each waypoint, as far as they don't depend on the clock. */
export const staysS = (visits: Visits) =>
  visits.map((visit, i) => (i > 0 && i < visits.length - 1 ? (visit?.stayMin ?? 0) * 60 : 0));

/** Seconds spent at each waypoint. */
export const waits = (times: StopTime[]) =>
  times.map(({ arrive, leave }) => Math.round((leave - arrive) / 1000));

/** Seconds at the stops altogether. */
export const waitedS = (times: StopTime[]) => waits(times).reduce((sum, s) => sum + s, 0);

/** `1-45,2-30`: the stop's index and its value, for shared links. */
export function visitParam<K extends keyof Visit>(visits: Visits, key: K): string {
  return visits
    .flatMap((visit, i) => {
      const value = visit?.[key];
      if (value === undefined || i === 0 || i === visits.length - 1) return [];
      // to the minute, as the fields have it
      const text = key === "stayMin" ? value : `${new Date(value).toISOString().slice(0, 16)}Z`;
      return [`${i}-${text}`];
    })
    .join(",");
}

/** What is at the stops, for shared links and the transit service. */
export function setVisits(params: URLSearchParams, visits: Visits) {
  for (const [key, field] of [
    ["stay", "stayMin"],
    ["after", "leaveAfter"],
    ["by", "arriveBy"],
  ] as const) {
    const value = visitParam(visits, field);
    if (value) params.set(key, value);
  }
}

/** The visit at waypoint `index` of a shared link. What can't be read is left out. */
export function visitFrom(params: URLSearchParams, index: number): Visit | undefined {
  const value = (key: string) => {
    const part = params
      .get(key)
      ?.split(",")
      .find((p) => p.startsWith(`${index}-`));
    return part?.slice(part.indexOf("-") + 1) ?? "";
  };
  const visit: Visit = {};
  const stay = Number(value("stay"));
  if (Number.isInteger(stay) && stay > 0 && stay <= MAX_STAY_MIN) visit.stayMin = stay;
  const leaveAfter = Date.parse(value("after"));
  if (Number.isFinite(leaveAfter)) visit.leaveAfter = leaveAfter;
  const arriveBy = Date.parse(value("by"));
  if (Number.isFinite(arriveBy)) visit.arriveBy = arriveBy;
  return Object.keys(visit).length ? visit : undefined;
}
