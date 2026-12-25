import { changeWorth, type SearchOn } from "../changes.ts";
import type { MotisItinerary } from "../motis.ts";
import { isMeasured } from "./delays.ts";
import { ridesOf, vehicleId } from "./network.ts";
import { networkOf } from "./search.ts";
import { type Arrival, Weighed } from "./weigh.ts";

/**
 * When one gets there, with its chances, on every connection of a plan: following it for as long as
 * its changes work out, and with the best way on when one doesn't. docs/data-sources/transit.md,
 * "Chances".
 */
export interface Chances {
  /** There by then in half of the cases. */
  likely: string;
  /** There by then in 95 of 100; without: that can't be said, too much would have to go right. */
  sure?: string;
  /** With "arrive by": the chance to be there in time. */
  inTime?: number;
  /** The delays of some vehicle here aren't measured where it runs: a guess. */
  guessed?: true;
}

const SURE = 0.95;
/** Ceiled to the minute: nobody is told a time they are only just not there by. */
const iso = (s: number) => new Date(Math.ceil(s / 60) * 60_000).toISOString();

/** "95 %" only where it is: 0.949 isn't. */
const percent = (p: number) => Math.floor(p * 100) / 100;

interface Rated {
  it: MotisItinerary;
  arrival: Arrival;
}

/**
 * The one to suggest. To be there by a time: the last one to leave that is there in time in 95 of 100
 * cases, or the surest. Else as `weigh` in changes.ts, with the arrival one can expect.
 */
function best(rated: Rated[], deadline: number | undefined): MotisItinerary | undefined {
  if (deadline !== undefined) {
    const chance = ({ arrival }: Rated) => percent(arrival.chance(deadline));
    const sure = rated.filter((r) => chance(r) >= SURE);
    const leaves = ({ it }: Rated) => Date.parse(it.startTime);
    return sure.length
      ? sure.reduce((a, b) => (leaves(b) > leaves(a) ? b : a)).it
      : rated.toSorted((a, b) => chance(b) - chance(a) || leaves(b) - leaves(a))[0]?.it;
  }
  const worth = changeWorth(rated.map((r) => r.it));
  const cost = ({ it, arrival }: Rated) =>
    arrival.mean / 60 + 0.25 * (it.duration / 60) + it.transfers * worth;
  return rated.toSorted((a, b) => cost(a) - cost(b))[0]?.it;
}

/**
 * `trips` with their chances, and with another one `recommended` if they say so. Unchanged when
 * there was no time to look at what happens after missed changes: then they would be wrong.
 */
export async function withChances(
  trips: MotisItinerary[],
  o: {
    query: URLSearchParams;
    search: SearchOn;
    signal: AbortSignal;
    now: number;
    /** With "arrive by": then (ms since 1970). */
    deadline?: number | undefined;
  },
): Promise<MotisItinerary[]> {
  const { net, complete } = await networkOf(trips, o.query, o.search, o.signal, o.now);
  if (!complete || !net.vehicles.size) return trips;
  const weighed = new Weighed(net, o.now / 1000);
  const deadline = o.deadline === undefined ? undefined : o.deadline / 1000;
  const rated = trips.flatMap((it) => {
    const arrival = weighed.arrivalOf(it);
    return arrival ? [{ it, arrival }] : [];
  });
  const suggesting = trips.some((it) => it.recommended === true);
  const top = suggesting ? best(rated, deadline) : undefined;
  return trips.map((it) => {
    const arrival = rated.find((r) => r.it === it)?.arrival;
    const { recommended: _, ...rest } = it;
    const kept = top ? { ...rest, ...(it === top ? { recommended: true } : {}) } : it;
    const likely = arrival?.by(0.5);
    if (!arrival || likely === undefined) return kept;
    const sure = arrival.by(SURE);
    const chances: Chances = {
      likely: iso(likely),
      ...(sure === undefined ? {} : { sure: iso(sure) }),
      ...(deadline === undefined ? {} : { inTime: percent(arrival.chance(deadline)) }),
      ...(ridesOf(it).every((ride) => {
        const v = net.vehicles.get(vehicleId(ride));
        return v && isMeasured({ ...v, since: 0 });
      })
        ? {}
        : { guessed: true }),
    };
    return { ...kept, chances };
  });
}
