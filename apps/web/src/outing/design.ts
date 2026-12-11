/*
 * A designed Tour (GLOSSARY.md, #178): the user picks a goal (a peak, a hut, a viewpoint) and
 * the app proposes where the hike starts and ends, by the whole Outing. The transit service
 * knows the stops and hikers' car parks within a few hours' hike of the goal, with hiking
 * times (/api/transit/v1/tour-starts); here the pairs are ranked by the time door to door.
 * Choosing one makes start → goal → end the trip, with an Outing around it (OutingCard plans
 * it exactly, DIN time included). Kotlin port: core/outing/Design.kt.
 */
import {
  DEFAULT_ROUTE_OPTIONS,
  fetchLiveRoute,
  type Route,
  type RouteOptions,
} from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import type { TransitTime } from "../state.tsx";
import {
  optionsQuery,
  planTransit,
  type TransitItinerary,
  type TransitQuery,
} from "../transit/motis.ts";
import { bestItinerary } from "./outing.ts";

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
  /** Approach + hike up and down + Return, in seconds (waiting times left out). */
  totalS: number;
  /** The Approach's start, epoch ms. */
  leave: number;
}

export type DesignApproach = "transit" | "car";

/** A side of the hike shorter than this is no hike (a stop at the summit). */
const MIN_HIKE_S = 20 * 60;
/** Starts and ends asked for an Approach / a Return (the quickest hikes). */
const CANDIDATES = 5;
/** Suggestions offered. */
const SUGGESTIONS = 3;
/** Without a time chosen, a Tour starts the next morning at 08:00 once it's this late. */
const LATE_START_HOUR = 10;

/** When a Tour leaves without a time chosen: now in the morning, else 08:00 the next day. */
export function hikingDay(now: number): number {
  const d = new Date(now);
  if (d.getHours() < LATE_START_HOUR) return now;
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

interface StartDto {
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

const duration = (it: TransitItinerary | undefined) =>
  it ? (it.end - it.start) / 1000 : undefined;

/**
 * Up to three Tours to the goal, the quickest door to door first. By public transport a Tour
 * may end at another stop than it starts; by car it comes back to the car park.
 */
export async function designTour(
  input: DesignInput,
  signal?: AbortSignal,
  deps: DesignDeps = realDeps,
  now = Date.now(),
): Promise<TourSuggestion[]> {
  const sac = input.options.hikeDifficulty;
  const found = await deps.starts(input.goal.lngLat, sac, signal);
  const time = input.time.time ?? hikingDay(now);
  const arriveBy = input.time.arriveBy && input.time.time !== undefined;
  const query = (from: LngLat, to: LngLat, at: number, by: boolean): TransitQuery => ({
    from,
    to,
    time: at,
    arriveBy: by,
    ...optionsQuery({ ...input.options, sharing: false, parkRide: false, bikeOnBoard: false }),
  });

  if (input.approach === "car") {
    const parks = found.carParks
      .filter((c) => c.timeS >= MIN_HIKE_S)
      .slice(0, CANDIDATES)
      .map((c) => endOf(c, "carPark"));
    const drives = await Promise.all(
      parks.map((p) => deps.drive(input.home, p.place.lngLat, signal).catch(() => undefined)),
    );
    return parks
      .flatMap((p, i) => {
        const d = drives[i];
        if (!d) return [];
        // arriving by a time: at the car park then, and up the hill from there
        const leave = arriveBy ? time - d.timeS * 1000 : time;
        return [{ start: p, end: p, totalS: 2 * (d.timeS + p.hikeS), leave }];
      })
      .sort((a, b) => a.totalS - b.totalS)
      .slice(0, SUGGESTIONS);
  }

  const stops = found.stops
    .filter((s) => s.timeS >= MIN_HIKE_S)
    .slice(0, CANDIDATES)
    .map((s) => endOf(s, "stop"));
  // there: one plan per start; back: one per end, from when the quickest Tour would end
  const there = await Promise.all(
    stops.map((s) =>
      deps
        .plan(query(input.home, s.place.lngLat, time, arriveBy), signal)
        .then((p) => bestItinerary(p.itineraries, arriveBy))
        .catch(() => undefined),
    ),
  );
  const arrivals = there.flatMap((it, i) => (it ? [it.end + (stops[i]?.hikeS ?? 0) * 1000] : []));
  if (!arrivals.length) return [];
  const atGoal = Math.min(...arrivals);
  const back = await Promise.all(
    stops.map((s) =>
      deps
        .plan(query(s.place.lngLat, input.home, atGoal + s.hikeS * 1000, false), signal)
        .then((p) => bestItinerary(p.itineraries, false))
        .catch(() => undefined),
    ),
  );
  const pairs: TourSuggestion[] = [];
  for (const [i, start] of stops.entries())
    for (const [j, end] of stops.entries()) {
      const up = duration(there[i]);
      const down = duration(back[j]);
      if (up === undefined || down === undefined || !there[i]) continue;
      pairs.push({
        start,
        end,
        totalS: up + start.hikeS + end.hikeS + down,
        leave: there[i].start,
      });
    }
  return pairs.sort((a, b) => a.totalS - b.totalS).slice(0, SUGGESTIONS);
}

const realDeps: DesignDeps = {
  starts: async ([lon, lat], sac, signal) => {
    const res = await fetch(
      `/api/transit/v1/tour-starts?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&sac=${sac}`,
      { signal: withTimeout(signal) },
    );
    if (!res.ok) throw new Error(`tour starts ${res.status}`);
    return res.json();
  },
  plan: (q, signal) => planTransit(q, signal),
  drive: (from, to, signal) => fetchLiveRoute([from, to], "auto", DEFAULT_ROUTE_OPTIONS, signal),
};
