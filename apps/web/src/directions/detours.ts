import { cumulative, pointAlong } from "../lib/geo.ts";
import type { AlongPlace } from "./alongRoute.ts";
import { MAX_MATRIX_PAIRS, travelTimes } from "./stopPlanning.ts";
import {
  type Route,
  type RouteOptions,
  routeSpeed,
  type StreetMode,
  tripTime,
} from "./valhalla.ts";

/**
 * How much longer the trip gets with a stop: the way from a point of the route before the place
 * to it and on to a point after it, minus the way between the two points. One matrix answers
 * for several places near each other.
 */

/** How far before and after the places their part of the route begins and ends: by car room for
 * an exit or two of a motorway. And the longest part between them. */
const REACH: Record<StreetMode, { leadM: number; spanM: number }> = {
  auto: { leadM: 15_000, spanM: 50_000 },
  bicycle: { leadM: 3_000, spanM: 10_000 },
  pedestrian: { leadM: 1_500, spanM: 5_000 },
};
/** Each place is a source and a target, beside the part's two ends. */
const MAX_PLACES = Math.floor(Math.sqrt(MAX_MATRIX_PAIRS)) - 1;
const AT_ONCE = 2;
/** The chosen route is a slower one than the router's between the same points, not only timed a
 * little differently. */
const SLOWER_S = 180;

type Line = Pick<Route, "shape" | "maneuvers"> & { alternative: boolean };

/**
 * Places in route order, together while they are near each other and no stop is between them:
 * the trip goes to the stop anyway, so a part must not leave its detour out.
 */
export function groupAlong(places: AlongPlace[], spanM: number, stopsM: number[]): AlongPlace[][] {
  const groups: AlongPlace[][] = [];
  for (const p of places) {
    const group = groups.at(-1);
    const from = group?.[0]?.alongM ?? Number.NEGATIVE_INFINITY;
    const apart = stopsM.some((stop) => stop > from && stop <= p.alongM);
    if (group && group.length < MAX_PLACES && p.alongM - from <= spanM && !apart) group.push(p);
    else groups.push([p]);
  }
  return groups;
}

/** Seconds from the start of the route to a point of it. */
function timeTo({ maneuvers }: Line, cum: number[], alongM: number): number {
  let time = 0;
  for (const m of maneuvers) {
    const [from, to] = [cum[m.beginShapeIndex] ?? 0, cum[m.endShapeIndex] ?? 0];
    if (alongM < to) return time + (m.timeS * Math.max(0, alongM - from)) / (to - from);
    time += m.timeS;
  }
  return time;
}

/** Tells the seconds each stop adds as it becomes known, null when the router has no way there. */
export async function findDetours(
  route: Line,
  places: AlongPlace[],
  { mode, options, live }: { mode: StreetMode; options: RouteOptions; live: boolean },
  tell: (id: string, seconds: number | null) => void,
  signal: AbortSignal,
): Promise<void> {
  const { leadM, spanM } = REACH[mode];
  const cum = cumulative(route.shape);
  const lengthM = cum.at(-1) ?? 0;
  // On a short walk a stop can change the street all the way to the destination.
  // Use the real ends (or intervening stops) when the walk fits in one group span.
  const shortWalk = mode === "pedestrian" && lengthM <= spanM;
  const marginM = shortWalk ? lengthM : leadM;
  const stopsM = route.maneuvers.flatMap((m) =>
    m.stop === undefined ? [] : [cum[m.beginShapeIndex] ?? 0],
  );
  // The matrix doesn't know a speed of one's own on motorways, the route's times do: all without it.
  const own = mode === "auto" && routeSpeed(mode, options) !== undefined;
  const usual = own ? { ...options, speeds: {} } : options;
  const left = groupAlong(places, spanM, stopsM);
  const work = async () => {
    for (let group = left.shift(); group && !signal.aborted; group = left.shift()) {
      const [first, last] = [group[0]?.alongM ?? 0, group.at(-1)?.alongM ?? 0];
      const from = Math.max(first - marginM, 0, ...stopsM.filter((stop) => stop <= first));
      const to = Math.min(last + marginM, lengthM, ...stopsM.filter((stop) => stop > last));
      const [before, after] = [from, to].map((m) => pointAlong(route.shape, cum, m).point);
      if (!before || !after) return;
      const stops = group.map((p) => p.lngLat);
      const times = await travelTimes(
        [before, ...stops],
        [...stops, after],
        mode,
        options,
        live,
        signal,
        true,
      ).catch(() => []);
      if (signal.aborted) return;
      const quickest = times[0]?.[stops.length] ?? null;
      const chosen = timeTo(route, cum, to) - timeTo(route, cum, from);
      const slower = quickest === null || chosen > quickest + SLOWER_S;
      // The matrix ignores route selection. On a short walk we know the full time
      // of a selected alternative, so its extra minutes don't count against the stop.
      const straight = (shortWalk && route.alternative) || (slower && !own) ? chosen : quickest;
      for (const [i, { id, lngLat }] of group.entries()) {
        const [there, on] = [times[0]?.[i], times[i + 1]?.[stops.length]];
        let through = there != null && on != null ? there + on : null;
        // (no answer at all: the router is down or busy, no reason to ask it more)
        if (through === null && times.length)
          through = await tripTime([before, lngLat, after], mode, usual, live, signal).catch(
            () => null,
          );
        if (signal.aborted) return;
        tell(id, through === null || straight === null ? null : Math.max(0, through - straight));
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}
