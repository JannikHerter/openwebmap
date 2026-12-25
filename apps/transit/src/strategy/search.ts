import { queryOn, type SearchOn, stationOffsets } from "../changes.ts";
import type { Departure, MotisItinerary, MotisLeg } from "../motis.ts";
import { addTrips, isRide, type Network } from "./network.ts";

/**
 * The trips a strategy is made of: what MOTIS finds from each change if its vehicle is missed, and
 * from there again. MOTIS goes by what is foreseen now and never names a train that has
 * left before one gets there, although it may be late too. So each change is also looked at as if one
 * got there a quarter of an hour earlier. In the replay of real days that kept 77 % of what all trips
 * of the country together win (Germany; apps/transit/replay/README.md): a search inside MOTIS that
 * looks at all of them is to take its place.
 */

const MIN = 60_000;
/** As if one got to each change so much earlier. */
const EARLY_MS = 15 * MIN;
/** How often it looks from what it found, and at most from how many places altogether. */
const ROUNDS = 4;
const MAX_SEARCHES = 60;
/** Minutes: long enough for the first train in the morning. */
const MAX_TRAVEL_MIN = 16 * 60;

const ms = (iso: string) => Date.parse(iso);

/** Where to look on from a trip: after each vehicle that is missed or doesn't run, and a little before one gets to each. */
export function departuresOf(it: MotisItinerary, now: number): Departure[] {
  const out: Departure[] = [];
  let arriving: MotisLeg | undefined;
  for (const onward of it.legs.filter(isRide)) {
    if (onward.interlineWithPreviousLeg !== true) {
      const fromOffsets = stationOffsets({ arriving, onward });
      const missed = ms(onward.startTime) + MIN;
      for (const at of arriving ? [missed, ms(arriving.endTime) - EARLY_MS] : [missed])
        out.push({
          time: new Date(Math.max(at, now)).toISOString(),
          maxTravelTime: MAX_TRAVEL_MIN,
          fromOffsets,
        });
    }
    arriving = onward;
  }
  return out;
}

const keyOf = (d: Departure) =>
  `${d.time} ${d.fromOffsets
    .map((o) => o.stopId)
    .sort()
    .join("\u0000")}`;

/**
 * The network of `trips` and of the ways on from them. Ends with what it has when `signal` does;
 * `complete`: it didn't have to.
 */
export async function networkOf(
  trips: MotisItinerary[],
  query: URLSearchParams,
  search: SearchOn,
  signal: AbortSignal,
  now: number,
): Promise<{ net: Network; searches: number; complete: boolean }> {
  const net = addTrips(trips);
  const asked = new Set<string>();
  let found = trips;
  let failed = false;
  const asking = queryOn(query, trips.flatMap((it) => it.legs).find(isRide));
  for (let round = 0; round < ROUNDS && found.length && !signal.aborted; round++) {
    const next: Departure[] = [];
    for (const d of found.flatMap((it) => departuresOf(it, now))) {
      const key = keyOf(d);
      if (asked.has(key) || asked.size >= MAX_SEARCHES) continue;
      asked.add(key);
      next.push(d);
    }
    if (!next.length) break;
    const answers = await search(asking, next).catch(() => undefined);
    failed ||= !answers || answers.some((a) => !a);
    found = (answers ?? []).flatMap((a) => a ?? []);
    addTrips(found, net);
  }
  return { net, searches: asked.size, complete: !failed && !signal.aborted };
}
