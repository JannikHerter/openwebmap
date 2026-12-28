import { distanceM, type LatLon } from "./geo.ts";
import type { Motis, MotisStop, Turn } from "./motis.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Where public transport takes one within a given time, door to door: the stops, and how far one
 * can still walk from each. For the travel-time area on the map (reach-area.ts) and questions like
 * "a pool, at most an hour by train" ("Ask the map", #862): it answers which places are in reach,
 * not how to get there, that is a plan. By the timetable, not by live data.
 * docs/data-sources/transit.md#where-one-gets-to-in-time
 */

/** [lon, lat, metres one can still walk from there] */
export type ReachStop = [number, number, number];

/** A stop's place, and the quickest way there from the door, in seconds. */
export interface Reached extends LatLon {
  travelS: number;
}

/** Why public transport reaches nothing: no stop near, or none that anything leaves in that hour. */
export type NoReach = "no-stops" | "no-departures";

export interface ReachQuery {
  from: LatLon;
  /** One leaves within an hour from then (epoch ms), whenever it suits best. */
  time: number;
  maxS: number;
  /** Only with these (MOTIS' `transitModes`). */
  modes?: string | undefined;
}

export interface ReachDeps {
  motis: Motis;
  valhalla: Valhalla;
  /** Waits for a place among MOTIS' searches (line.ts). */
  turn?: Turn;
}

/** A walk is this much longer than the straight line. */
export const DETOUR = 1.3;
/** Nobody asked for a hike: at most this long to the first stop, and from the last one. */
export const MAX_WALK_S = 20 * 60;
/** Close enough to walk to at all. */
const MIN_RADIUS_M = 100;
export const HOUR_MS = 3_600_000;

/** Metres one gets in a straight line, walking for so long. */
export const walkRadiusM = (seconds: number, speed: number) =>
  (Math.min(MAX_WALK_S, seconds) * speed) / DETOUR;

/** From when until when MOTIS has timetables: from its config.yml (scripts/data/import-transit.sh). */
export function timetableRange(config: string): { from: number; until: number } | undefined {
  const from = Date.parse(/^ {2}first_day: (\d{4}-\d\d-\d\d)$/m.exec(config)?.[1] ?? "");
  const days = Number(/^ {2}num_days: (\d+)$/m.exec(config)?.[1]);
  return from && days ? { from, until: from + days * 24 * HOUR_MS } : undefined;
}

/** Stops looked at around the start (one per name), the nearest ones. */
const STARTS = 100;
/** Boards asked for at once, and how many departures of each (MOTIS gives at most 200). */
const BOARDS_AT_ONCE = 4;
const BOARD = 100;
const BOARD_PAGES = 3;
/**
 * One-to-all searches of one answer. All departures of the hour would be 150 and more in a city. With
 * 24 the area has 82–100 % of what 150 reach. Longer trips are tens of thousands of stops each.
 */
const SEARCHES = 24;
const LONG_S = 90 * 60;
const LONG_SEARCHES = 8;
/** After so long on a busy server the first ones, the most useful lines, are enough. */
const ENOUGH_MS = 6000;
const ENOUGH_SEARCHES = 8;
/** A train at the edge of the walk matters more than one more bus round the corner. */
const TRAIN_BONUS_S = 10 * 60;
const TRAIN = /RAIL|SUBWAY|METRO|SUBURBAN|LONG_DISTANCE/;

/** A departure one can take: walk `walkS`, then leave from this platform at `at`. */
interface Boarding {
  stopId: string;
  walkS: number;
  at: number;
}

export async function reachedStops(
  deps: ReachDeps,
  query: ReachQuery,
  signal?: AbortSignal,
): Promise<Reached[] | NoReach> {
  const { motis } = deps;
  const { maxS } = query;
  const starts = await startStops(deps, query.from, signal);
  if (!starts.length) return "no-stops";
  const lines = await linesFrom(motis, starts, query, signal);
  if (!lines.length) return "no-departures";
  const best = new Map<number, Reached>();
  const enough = Date.now() + ENOUGH_MS;
  const turn: Turn = deps.turn ?? ((ask) => ask());
  // One after another: an answer is up to tens of thousands of stops. And not stopped halfway when
  // the client is gone, as MOTIS wouldn't notice: then the next one isn't asked.
  const searches = boardingsOf(lines, maxS > LONG_S ? LONG_SEARCHES : SEARCHES);
  for (const [i, b] of searches.entries()) {
    signal?.throwIfAborted();
    if (i >= ENOUGH_SEARCHES && Date.now() > enough) break;
    const found = await turn(
      () => motis.reachedPlaces(b.stopId, new Date(b.at), (maxS - b.walkS) / 60, query.modes),
      signal,
    );
    for (const { lat, lon, minutes } of found) {
      const travelS = b.walkS + minutes * 60;
      // (platforms share a place, to about 10 m)
      const key = Math.round(lat * 1e4) * 1e7 + Math.round(lon * 1e4);
      if (travelS <= maxS && travelS < (best.get(key)?.travelS ?? Number.POSITIVE_INFINITY))
        best.set(key, { lat, lon, travelS });
    }
  }
  return [...best.values()];
}

/** The stops one can walk to, one per name, with the walk in whole minutes (as plans count it). */
async function startStops(
  { motis, valhalla }: ReachDeps,
  from: LatLon,
  signal?: AbortSignal,
): Promise<Array<{ stopId: string; walkS: number }>> {
  const near = await motis.stopsNear(from, MAX_WALK_S * valhalla.walkSpeed, signal);
  const byName = new Map<string, MotisStop>();
  for (const s of near.sort((a, b) => distanceM(from, a) - distanceM(from, b)))
    if (!byName.has(s.name)) byName.set(s.name, s);
  const stops = [...byName.values()].slice(0, STARTS);
  if (!stops.length) return [];
  const [walks] = await valhalla.matrix([from], stops, "pedestrian", signal);
  return stops
    .map(({ stopId }, i) => ({
      stopId,
      walkS: Math.ceil((walks?.[i]?.timeS ?? Number.POSITIVE_INFINITY) / 60) * 60,
    }))
    .filter(({ walkS }) => walkS <= MAX_WALK_S)
    .sort((a, b) => a.walkS - b.walkS);
}

/**
 * The departures of the hour, by line and direction: each from the nearest stop it leaves from.
 * The most useful lines first.
 */
async function linesFrom(
  motis: Motis,
  starts: Array<{ stopId: string; walkS: number }>,
  { time, maxS, modes }: ReachQuery,
  signal?: AbortSignal,
): Promise<Boarding[][]> {
  const allowed = modes ? new Set(modes.split(",")) : undefined;
  const lines = new Map<string, { train: boolean; walkS: number; boardings: Boarding[] }>();
  const board = async ({ stopId, walkS }: { stopId: string; walkS: number }) => {
    const until = time + walkS * 1000 + HOUR_MS;
    let from = time + walkS * 1000;
    for (let page = 0; page < BOARD_PAGES; page++) {
      const { stopTimes } = await motis.stopTimes(
        `?${new URLSearchParams({ stopId, n: String(BOARD), time: new Date(from).toISOString() })}`,
        signal,
      );
      let last = from;
      for (const s of stopTimes) {
        // (one-to-all knows no live data either)
        const at = Date.parse(s.place.scheduledDeparture ?? "");
        if (!Number.isFinite(at)) continue;
        last = Math.max(last, at);
        if (at < from || at >= until || !s.place.stopId) continue;
        if (allowed && !allowed.has(s.mode)) continue;
        const key = `${s.mode}|${s.routeShortName}|${s.headsign}`;
        const line = lines.get(key);
        if (!line || walkS < line.walkS)
          lines.set(key, {
            train: TRAIN.test(s.mode),
            walkS,
            boardings: [{ stopId: s.place.stopId, walkS, at }],
          });
        else if (walkS === line.walkS) line.boardings.push({ stopId: s.place.stopId, walkS, at });
      }
      if (stopTimes.length < BOARD || last >= until || last <= from) return;
      from = last;
    }
  };
  const next = starts.filter(({ walkS }) => walkS < maxS).values();
  await Promise.all(
    Array.from({ length: BOARDS_AT_ONCE }, async () => {
      for (const start of next) await board(start);
    }),
  );
  const rank = (l: { train: boolean; walkS: number }) => l.walkS - (l.train ? TRAIN_BONUS_S : 0);
  return [...lines.values()].sort((a, b) => rank(a) - rank(b)).map((l) => l.boardings);
}

/**
 * The departures to search from: one of every line, then a second one, far from the first, and so
 * on. Where little runs that is every departure there is. One at a fixed minute mostly waits.
 */
function boardingsOf(lines: Boarding[][], most: number): Boarding[] {
  const spread = lines.map(farApart);
  const out: Boarding[] = [];
  for (let round = 0; spread.some((l) => round < l.length); round++)
    for (const line of spread) {
      const b = line[round];
      // (a search also finds what leaves there in the next minute)
      if (!b || out.some((o) => o.stopId === b.stopId && b.at - o.at >= 0 && b.at - o.at <= 60_000))
        continue;
      out.push(b);
      if (out.length === most) return out;
    }
  return out;
}

/** The middle one first, then always the one furthest from those before. */
function farApart(line: Boarding[]): Boarding[] {
  const rest = [...line].sort((a, b) => a.at - b.at);
  const out = rest.splice(Math.floor(rest.length / 2), 1);
  while (rest.length) {
    const gap = (b: Boarding) => Math.min(...out.map((o) => Math.abs(o.at - b.at)));
    let best = 0;
    for (let i = 1; i < rest.length; i++)
      if (gap(rest[i] as Boarding) > gap(rest[best] as Boarding)) best = i;
    out.push(...rest.splice(best, 1));
  }
  return out;
}

/** Of the stops in one square the one with the most time left stands for all; few enough of them. */
export function thinned(
  stops: Reached[],
  maxS: number,
  walkSpeed: number,
  most: number,
): ReachStop[] {
  const byTime = [...stops].sort((a, b) => a.travelS - b.travelS);
  // (degrees: about 200 m, then coarser)
  for (let square = 0.002; ; square *= 1.5) {
    const kept = new Map<string, ReachStop>();
    for (const { lat, lon, travelS } of byTime) {
      const key = `${Math.floor(lat / square)} ${Math.floor(lon / square)}`;
      if (!kept.has(key))
        kept.set(key, [
          Number(lon.toFixed(5)),
          Number(lat.toFixed(5)),
          Math.round(Math.max(MIN_RADIUS_M, walkRadiusM(maxS - travelS, walkSpeed))),
        ]);
    }
    if (kept.size <= most) return [...kept.values()];
  }
}
