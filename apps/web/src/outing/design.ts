/*
 * A designed Tour (GLOSSARY.md, #178): the user picks a goal (a peak, a hut, a viewpoint) and
 * the app proposes where the hike starts and ends, by the whole Outing. The transit service
 * knows the stops and hikers' car parks within a few hours' hike of the goal, with hiking
 * times (/api/transit/v1/tour-starts); here the pairs are ranked by the time door to door.
 * Choosing one makes start → goal → end the trip, with an Outing around it (OutingCard plans
 * it again, the same way). Kotlin port: core/outing/Design.kt.
 */
import {
  DEFAULT_ROUTE_OPTIONS,
  fetchLiveRoute,
  type Route,
  type RouteOptions,
} from "../directions/valhalla.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { loadZones } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import {
  optionsQuery,
  planOnce,
  type TransitItinerary,
  type TransitQuery,
} from "../transit/motis.ts";
import { fromLocalInput, toLocalInput } from "../transit/time.ts";
import { bestItinerary, endOfDay, tourDuration } from "./outing.ts";

/** Where a Tour can start or end, and how long the hike from there to the goal takes. */
export interface TourEnd {
  place: Place;
  /** Valhalla's hiking time to the goal (no heights: not DIN 33466). */
  hikeS: number;
}

/** A proposed Tour: up from `start`, down to `end` (by car: the same car park). */
export interface TourSuggestion {
  start: TourEnd;
  end: TourEnd;
  /** The hike, start → goal → end: DIN 33466 with heights where the route has them. */
  hikeS: number;
  /** Door to door, waits included (s). */
  totalS: number;
  /** The Approach's start, epoch ms. */
  leave: number;
}

export type DesignApproach = "transit" | "car";

export interface DesignResult {
  suggestions: TourSuggestion[];
  /** Starts found near the goal: none, or none with a connection there and back that day. */
  starts: number;
}

/** A side of the hike shorter than this is no hike (a stop at the summit). */
export const MIN_HIKE_S = 20 * 60;
/** Starts and ends asked for an Approach / a Return (the quickest hikes, one per place). */
const CANDIDATES = 4;
/** Candidates closer than this are one place (a village's stops): the quickest stands for it. */
const SAME_PLACE_M = 1000;
/** Suggestions offered. */
const SUGGESTIONS = 3;
/** Pairs checked with heights and their way back at most, to find those (by public transport). */
const CHECKED = 5;
/** Without a time chosen, a Tour starts at 08:00 (the next day once it's this late). */
const LATE_START_HOUR = 10;
const EARLY_START_HOUR = 6;

/**
 * When a Tour leaves without a time chosen, on the clock at home: now in the morning, else 08:00
 * (the next day after 10:00).
 */
export function hikingDay(now: number, timeZone: string): number {
  const today = toLocalInput(now, timeZone);
  const h = Number(today.slice(11, 13));
  if (h >= EARLY_START_HOUR && h < LATE_START_HOUR) return now;
  const day = Date.parse(`${today.slice(0, 10)}T08:00Z`) + (h >= LATE_START_HOUR ? 86_400_000 : 0);
  return fromLocalInput(new Date(day).toISOString(), timeZone) as number;
}

export interface StartDto {
  id: string;
  name: string;
  lat: number;
  lon: number;
  timeS: number;
}

export interface DesignDeps {
  starts(
    goal: LngLat,
    sac: number,
    signal?: AbortSignal,
  ): Promise<{ stops: StartDto[]; carParks: StartDto[] }>;
  plan(q: TransitQuery, signal?: AbortSignal): Promise<{ itineraries: TransitItinerary[] }>;
  drive(from: LngLat, to: LngLat, signal?: AbortSignal): Promise<Route>;
  /** The hike through these points (with heights, for DIN 33466). */
  hike(points: LngLat[], options: RouteOptions, signal?: AbortSignal): Promise<Route>;
}

export interface DesignInput {
  goal: Place;
  home: LngLat;
  approach: DesignApproach;
  time: TransitTime;
  options: RouteOptions;
}

function endOf(dto: StartDto, kind: "stop" | "carPark"): TourEnd {
  return {
    place: {
      id: `${kind}:${dto.id}`,
      name: dto.name || (kind === "carPark" ? t("outingHikersParking") : dto.id),
      lngLat: [dto.lon, dto.lat],
      ...(kind === "carPark" ? { category: "amenity=parking", hiking: true } : {}),
    },
    hikeS: dto.timeS,
  };
}

/** The quickest hikes (the list comes quickest first), one per place. */
export function spread(list: StartDto[], kind: "stop" | "carPark"): TourEnd[] {
  const out: TourEnd[] = [];
  for (const dto of list) {
    if (dto.timeS < MIN_HIKE_S) continue;
    const end = endOf(dto, kind);
    if (out.some((o) => distanceM(o.place.lngLat, end.place.lngLat) < SAME_PLACE_M)) continue;
    out.push(end);
    if (out.length >= CANDIDATES) break;
  }
  return out;
}

/** A failed request is no answer; a cancelled one cancels the whole design. */
async function settle<T>(p: Promise<T>, signal?: AbortSignal): Promise<{ ok?: T; failed?: true }> {
  try {
    return { ok: await p };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { failed: true };
  }
}

/**
 * Up to three Tours to the goal, the quickest door to door first. By public transport a Tour
 * may end at another stop than it starts; by car it comes back to the car park. Throws when
 * the requests that decide failed (the caller says so, not "none found").
 */
export async function designTour(
  input: DesignInput,
  signal?: AbortSignal,
  deps: DesignDeps = realDeps,
  now = Date.now(),
): Promise<DesignResult> {
  const found = await deps.starts(input.goal.lngLat, input.options.hikeDifficulty, signal);
  const homeZone = (await loadZones([input.home]))(input.home);
  const time = input.time.time ?? hikingDay(now, homeZone);
  const arriveBy = input.time.arriveBy && input.time.time !== undefined;
  const hikeOptions: RouteOptions = { ...input.options, walkType: "hike", wheelchair: false };
  // DIN 33466 for the hike start → goal → end, else the flat estimate
  const din = async (a: TourEnd, b: TourEnd) => {
    const points = [a.place.lngLat, input.goal.lngLat, b.place.lngLat];
    const r = await settle(deps.hike(points, hikeOptions, signal), signal);
    return r.ok ? tourDuration(r.ok, "pedestrian").seconds : a.hikeS + b.hikeS;
  };

  if (input.approach === "car") {
    const parks = spread(found.carParks, "carPark");
    const drives = await Promise.all(
      parks.map((p) => settle(deps.drive(input.home, p.place.lngLat, signal), signal)),
    );
    if (parks.length && drives.every((d) => d.failed)) throw new Error("no drive");
    // every car park (four at most) with the hike's DIN time: the order is exact
    const out = await Promise.all(
      parks.flatMap((p, i) => {
        const d = drives[i]?.ok;
        if (!d) return [];
        return [
          din(p, p).then((hikeS): TourSuggestion => {
            // arriving by a time: at the car park then, and up the hill from there
            const leave = arriveBy ? time - d.timeS * 1000 : time;
            return { start: p, end: p, hikeS, totalS: 2 * d.timeS + hikeS, leave };
          }),
        ];
      }),
    );
    const suggestions = out.sort((a, b) => a.totalS - b.totalS).slice(0, SUGGESTIONS);
    return { suggestions, starts: parks.length };
  }

  const query = (from: LngLat, to: LngLat, at: number, by: boolean): TransitQuery => ({
    from,
    to,
    time: at,
    arriveBy: by,
    ...optionsQuery({
      ...input.options,
      sharing: false,
      bikeToStop: false,
      parkRide: false,
      bikeOnBoard: false,
    }),
  });
  const ask = (q: TransitQuery) =>
    settle(
      deps.plan(q, signal).then((p) => bestItinerary(p.itineraries, q.arriveBy)),
      signal,
    );
  const stops = spread(found.stops, "stop");
  // there: one plan per start; back: one per end, from when the quickest Tour gets there
  const there = await Promise.all(
    stops.map((s) => ask(query(input.home, s.place.lngLat, time, arriveBy))),
  );
  if (stops.length && there.every((r) => r.failed)) throw new Error("no plan");
  const atGoal = Math.min(
    ...there.flatMap((r, i) => (r.ok ? [r.ok.end + (stops[i]?.hikeS ?? 0) * 1000] : [])),
  );
  if (!Number.isFinite(atGoal)) return { suggestions: [], starts: stops.length };
  const back = await Promise.all(
    stops.map((s) => ask(query(s.place.lngLat, input.home, atGoal + s.hikeS * 1000, false))),
  );
  if (back.every((r) => r.failed)) throw new Error("no plan back");
  // every start with every end: a pair whose end is reached before the way back priced for it
  // leaves is exact; otherwise estimated (that way back's ride after the hike), and asked
  // again below if it is among the best
  const pairs: Array<{ i: number; j: number; totalS: number }> = [];
  for (const [i, start] of stops.entries())
    for (const [j, end] of stops.entries()) {
      const up = there[i]?.ok;
      const down = back[j]?.ok;
      if (!up || !down) continue;
      const atEnd = up.end + (start.hikeS + end.hikeS) * 1000;
      const home = atEnd > down.start ? atEnd + (down.end - down.start) : down.end;
      pairs.push({ i, j, totalS: (home - up.start) / 1000 });
    }
  pairs.sort((a, b) => a.totalS - b.totalS);
  let failed = 0;
  // the best pair, with the hike's DIN time and the way back it then catches, or nothing
  const check = async ({ i, j }: { i: number; j: number }): Promise<TourSuggestion | undefined> => {
    const start = stops[i] as TourEnd;
    const end = stops[j] as TourEnd;
    const up = there[i]?.ok as TransitItinerary;
    const hikeS = await din(start, end);
    // the hike (with heights) misses that way back: the next one then
    let down = back[j]?.ok as TransitItinerary;
    const atEnd = up.end + hikeS * 1000;
    if (atEnd > down.start) {
      const later = await ask(query(end.place.lngLat, input.home, atEnd, false));
      if (later.failed) failed++;
      if (!later.ok) return undefined;
      down = later.ok;
    }
    // home that day: the Outing plans the Return up to midnight
    if (down.start > endOfDay(up.start, homeZone)) return undefined;
    return { start, end, hikeS, totalS: (down.end - up.start) / 1000, leave: up.start };
  };
  // the best few; one that falls out makes room for the next
  const suggestions: TourSuggestion[] = [];
  let next = 0;
  while (suggestions.length < SUGGESTIONS && next < Math.min(pairs.length, CHECKED)) {
    const batch = pairs.slice(next, Math.min(CHECKED, next + SUGGESTIONS - suggestions.length));
    next += batch.length;
    for (const s of await Promise.all(batch.map(check))) if (s) suggestions.push(s);
  }
  if (!suggestions.length && failed) throw new Error("no plan back");
  return { suggestions: suggestions.sort((a, b) => a.totalS - b.totalS), starts: stops.length };
}

const realDeps: DesignDeps = {
  starts: async ([lon, lat], sac, signal) => {
    const q = `lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&sac=${sac}&min=${MIN_HIKE_S}`;
    const res = await fetch(`/api/transit/v1/tour-starts?${q}`, { signal: withTimeout(signal) });
    if (!res.ok) throw new Error(`tour starts ${res.status}`);
    return res.json();
  },
  // one request each (no second try with long walks): a design asks for several
  plan: (q, signal) => planOnce(q, signal),
  drive: (from, to, signal) => fetchLiveRoute([from, to], "auto", DEFAULT_ROUTE_OPTIONS, signal),
  hike: (points, options, signal) =>
    fetchLiveRoute(points, "pedestrian", options, signal, undefined, { elevation: true }),
};
