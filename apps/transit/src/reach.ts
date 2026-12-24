import type { LatLon } from "./geo.ts";
import { firstStops } from "./hikes.ts";
import type { Motis } from "./motis.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Where public transport takes one within a given time, door to door: the stops, and how far one
 * can still walk from each. For questions like "a pool, at most an hour by train" ("Ask the
 * map", ADR 0024): it answers which places are in reach, not how to get there, that is a plan.
 */

/** [lon, lat, metres one can still walk from there] */
export type ReachStop = [number, number, number];

/** A walk from a stop is this much longer than the straight line. */
const DETOUR = 1.3;
/** Nobody asked for a hike. */
const MAX_WALK_S = 20 * 60;
/** Close enough to walk to at all. */
const MIN_RADIUS_M = 100;
/**
 * A train an hour: leaving at one fixed minute reaches half of what leaving some time that hour
 * does (Ulm, 60 minutes: 318 squares of 1 km, with four departures 713).
 */
const EVERY_MIN = 15;
const DEPARTURES = 4;
/** Longer trips are tens of thousands of stops: only what two departures reach. */
const LONG_S = 90 * 60;

export async function transitReach(
  deps: { motis: Motis; valhalla: Valhalla },
  from: LatLon,
  time: Date,
  maxS: number,
  most: number,
  signal?: AbortSignal,
): Promise<ReachStop[]> {
  const first = await firstStops(deps, from, signal);
  const speed = deps.valhalla.walkSpeed;
  /** The seconds left at each stop's place (platforms share one, to about 10 m). */
  const left = new Map<string, { lat: number; lon: number; leftS: number }>();
  const every = maxS > LONG_S ? 2 * EVERY_MIN : EVERY_MIN;
  // one after another: each answer is up to tens of thousands of stops
  for (let min = 0; min < DEPARTURES * EVERY_MIN; min += every)
    for (const { s, walkS } of first) {
      if (walkS >= maxS) continue;
      const leave = new Date(time.getTime() + min * 60_000 + walkS * 1000);
      for (const { stop, minutes } of await deps.motis.oneToAll(
        s.stopId,
        leave,
        (maxS - walkS) / 60,
        signal,
      )) {
        const leftS = Math.min(MAX_WALK_S, maxS - walkS - minutes * 60);
        const key = `${stop.lat.toFixed(4)} ${stop.lon.toFixed(4)}`;
        if (leftS >= 0 && leftS > (left.get(key)?.leftS ?? -1))
          left.set(key, { lat: stop.lat, lon: stop.lon, leftS });
      }
    }
  return thinned([...left.values()], (leftS) => (leftS * speed) / DETOUR, most);
}

/** Of the stops in one square the one with the most time left stands for all; few enough of them. */
export function thinned(
  stops: Array<{ lat: number; lon: number; leftS: number }>,
  radius: (leftS: number) => number,
  most: number,
): ReachStop[] {
  const byTime = [...stops].sort((a, b) => b.leftS - a.leftS);
  // (degrees: about 200 m, then coarser)
  for (let square = 0.002; ; square *= 1.5) {
    const kept = new Map<string, ReachStop>();
    for (const { lat, lon, leftS } of byTime) {
      const key = `${Math.floor(lat / square)} ${Math.floor(lon / square)}`;
      if (!kept.has(key))
        kept.set(key, [
          Number(lon.toFixed(5)),
          Number(lat.toFixed(5)),
          Math.round(Math.max(MIN_RADIUS_M, radius(leftS))),
        ]);
    }
    if (kept.size <= most) return [...kept.values()];
  }
}
