import { changeWorth, queryOn } from "../changes.ts";
import type {
  ArrivalChances,
  MotisItinerary,
  MotisLeg,
  PlanOffset,
  StrategyQuestion,
} from "../motis.ts";

/**
 * When one gets there, with its chances, on every connection of a plan: following it for as long as
 * its changes work out, and with the best way on when one doesn't. MOTIS works it out
 * (scripts/data/transit-motis/README.md). docs/data-sources/transit.md, "Chances".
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

/** What the chances add to a trip of a plan. */
export interface TripChances {
  chances?: Chances;
  /** The trip to suggest, when one gets there with all that may go wrong. */
  recommended?: true;
}

/** Asks MOTIS for the chances of the question's trips; undefined: it can't do that. */
export type AskForChances = (
  query: URLSearchParams,
  question: StrategyQuestion,
) => Promise<ArrivalChances[] | undefined>;

/** A plan's trips, as far as the chances need them: some KB, where the whole plan can be a MB. */
export interface ChancesOf {
  query: string;
  /** Epoch ms: the first trip's start, and until when a vehicle can be of use. */
  time: number;
  until: number;
  /** In the plan's order; without `ask`: no chances. */
  trips: Array<{
    ask?: StrategyQuestion["trips"][number];
    leaves: number;
    minutes: number;
    transfers: number;
  }>;
  /** Minutes a change is worth. */
  worth: number;
  /** With "arrive by": then (ms since 1970). */
  deadline?: number;
  /** One of them is to be suggested. */
  suggesting: boolean;
  /** Somebody is on their way: the soonest counts, not the last one to leave in time. */
  following?: true;
  /** They can go on with the first one: another one has to be clearly better. */
  own?: true;
  /** One can't take one of that trip's rides any more, as foreseen. */
  broken?: true;
  /** They were told of a better way before. */
  suggested?: true;
  /** The ways to and from the stops, the trips' own among them. */
  fromOffsets: PlanOffset[];
  toOffsets: PlanOffset[];
}
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** What arrives this long after the last trip is looked at too. */
const BEYOND = 2 * HOUR;
/** Trips that arrive this long after the first one go without: each hour more makes it slower. */
const MUCH_LATER = 4 * HOUR;
/** Who misses the last train takes the first one in the morning: until then, by the clock there. */
const EVENING = 22.5 * HOUR;
const MORNING = 8 * HOUR;
/** MOTIS doesn't look further ahead. */
const LONGEST = 36 * HOUR;
const SURE = 0.95;
/** What another way has to be better by for somebody who is on theirs: minutes, or chances to be in time. */
export const SWITCH_MIN = 5;
const SWITCH_CHANCE = 0.05;
/** Once they were told of it, it stays better by this: it mustn't come and go with each minute of a delay. */
const STAY_MIN = 2;
const STAY_CHANCE = 0.02;
/**
 * What MOTIS calls 80, 95 and 99 % was 76, 90 and 95 % on real days (apps/transit/replay/README.md): it takes
 * the delays of a day for independent of each other, but they come together, and some things no past day
 * foresees. So the odds count a little less, and 25 of 1000 trips go wrong whatever they are.
 */
const TOGETHER = 0.85;
const UNFORESEEN = 0.025;
/** What adds up to 0.4999 is half of the cases. */
const ROUNDED = 5e-4;

const ms = (iso: string) => Date.parse(iso);
const iso = (at: number) => new Date(at).toISOString();
const isRide = (l: MotisLeg) => !!l.tripId;

/** Milliseconds since midnight on the clocks of `timeZone`. */
function clock(at: number, timeZone: string): number {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, timeStyle: "short" });
  const [h = 0, m = 0] = format.format(at).split(":").map(Number);
  return h * HOUR + m * MIN;
}

/** Until when a vehicle can be of use. */
function untilOf(trips: MotisItinerary[]): number {
  const last = trips.reduce((a, b) => (ms(b.endTime) > ms(a.endTime) ? b : a));
  const until = ms(last.endTime) + BEYOND;
  const tz = last.legs.findLast(isRide)?.to.tz;
  const time = clock(until, typeof tz === "string" ? tz : "UTC");
  if (time >= EVENING) return until + DAY - time + MORNING;
  return time < MORNING ? until - time + MORNING : until;
}

/** A trip as MOTIS wants to be told about it; undefined: no vehicle, or it doesn't say which. */
function asked(it: MotisItinerary, aboard: boolean): StrategyQuestion["trips"][number] | undefined {
  const rides: StrategyQuestion["trips"][number]["rides"] = [];
  let egress = 0;
  for (const leg of it.legs) {
    if (typeof leg.tripId !== "string") {
      egress += leg.duration;
      continue;
    }
    egress = 0;
    const { stopId: fromStopId } = leg.from;
    const { stopId: toStopId } = leg.to;
    if (!fromStopId || !toStopId) return undefined;
    const arrival = leg.scheduledEndTime ?? leg.endTime;
    const last = rides.at(-1);
    // (one stays in it: it goes on under another number)
    if (last && leg.interlineWithPreviousLeg === true) Object.assign(last, { toStopId, arrival });
    else {
      const departure = leg.scheduledStartTime ?? leg.startTime;
      rides.push({ tripId: leg.tripId, fromStopId, departure, toStopId, arrival });
    }
  }
  if (!rides.length) return undefined;
  return { rides, egress: Math.round(egress), ...(aboard ? { aboard: true as const } : {}) };
}

/**
 * The plan's ways to or from the stops, and its trips' own: some walk further than the others go
 * (plan.ts, `planLongWalks`).
 */
function withOwn(offsets: PlanOffset[], own: PlanOffset[]): PlanOffset[] {
  const known = new Map(offsets.map((o) => [o.stopId, o.duration]));
  const missing = own.filter((o) => {
    if ((known.get(o.stopId) ?? Number.POSITIVE_INFINITY) <= o.duration) return false;
    known.set(o.stopId, o.duration);
    return true;
  });
  return [...offsets, ...missing];
}

/** The chance on a real day of what MOTIS gives this one. */
function real(chance: number): number {
  const p = Math.min(1, Math.max(0, chance));
  const yes = p ** TOGETHER;
  return ((1 - UNFORESEEN) * yes) / (yes + (1 - p) ** TOGETHER);
}

/** The minute by which one is there with this chance. */
function by({ arrivals }: ArrivalChances, chance: number): string | undefined {
  let sum = 0;
  return arrivals.find((a) => {
    sum += a.chance;
    return real(sum) >= chance - ROUNDED;
  })?.time;
}

/** "95 %" only where it is: 0.949 isn't. */
const percent = (p: number) => Math.floor((p + ROUNDED) * 100) / 100;

const inTime = ({ arrivals }: ArrivalChances, deadline: number) =>
  percent(real(arrivals.reduce((sum, a) => sum + (ms(a.time) <= deadline ? a.chance : 0), 0)));

interface Rated {
  trip: ChancesOf["trips"][number];
  arrival: ArrivalChances;
}

/**
 * The one to suggest. To be there by a time: the last one to leave that is there in time in 95 of 100
 * cases, or the surest. Else as `weigh` in changes.ts, with the arrival one can expect.
 */
function best(all: Rated[], of: ChancesOf): Rated["trip"] | undefined {
  const { until, worth, deadline } = of;
  const own = of.own && of.trips[0];
  // (to go for a change that won't work, and see then, may be as good: but it is no advice)
  const others = of.broken ? all.filter((r) => r.trip !== own) : [];
  const rated = others.length ? others : all;
  // (without its chances nobody knows whether another one is better than theirs)
  if (own && !of.broken && !all.some((r) => r.trip === own)) return own;
  const cost = ({ trip, arrival: { arrivals, never } }: Rated) => {
    const expected = arrivals.reduce((sum, a) => sum + a.chance * (ms(a.time) - until), 0);
    // (not to be there counts as an hour later than the last that was looked at)
    const there = (expected + never * HOUR) / MIN;
    // (who is on the way doesn't leave later any more)
    if (of.following) {
      const more = of.suggested ? STAY_MIN : SWITCH_MIN;
      return there + trip.transfers * worth + (trip === own ? 0 : more);
    }
    return there + 0.25 * trip.minutes + trip.transfers * worth;
  };
  const cheapest = () => rated.toSorted((a, b) => cost(a) - cost(b))[0]?.trip;
  if (deadline !== undefined) {
    const chance = ({ arrival }: Rated) => inTime(arrival, deadline);
    // (too late with all of them: the soonest then)
    if (!rated.some((r) => chance(r) > 0)) return cheapest();
    if (of.following) {
      const surest = rated.toSorted((a, b) => chance(b) - chance(a) || cost(a) - cost(b))[0];
      const theirs = rated.find((r) => r.trip === own);
      const more = of.suggested ? STAY_CHANCE : SWITCH_CHANCE;
      const enough = surest && Math.min(SURE, chance(surest) - more);
      return theirs && enough !== undefined && chance(theirs) >= enough ? own : surest?.trip;
    }
    const sure = rated.filter((r) => chance(r) >= SURE);
    const leaves = ({ trip }: Rated) => trip.leaves;
    return sure.length
      ? sure.reduce((a, b) => (leaves(b) > leaves(a) ? b : a)).trip
      : rated.toSorted((a, b) => chance(b) - chance(a) || leaves(b) - leaves(a))[0]?.trip;
  }
  return cheapest();
}

/** What to ask for the chances of a plan's trips; undefined: nothing, there is no vehicle in them. */
export function chancesOf(
  trips: MotisItinerary[],
  plan: {
    query: URLSearchParams;
    fromOffsets: PlanOffset[];
    toOffsets: PlanOffset[];
    deadline?: number | undefined;
    /**
     * Somebody is on their way, with the first trip if it is their `own`. `aboard`: all of them
     * start in the vehicle they sit in. `broken`: a ride of theirs is cancelled or will be missed.
     */
    following?: {
      now: number;
      aboard: boolean;
      own: boolean;
      broken?: boolean;
      /** They were told of a better way before. */
      suggested?: boolean;
    };
  },
): ChancesOf | undefined {
  const { following } = plan;
  const first = Math.min(...trips.map((it) => ms(it.endTime)));
  const asking = trips.map((it) =>
    ms(it.endTime) <= first + MUCH_LATER ? asked(it, following?.aboard === true) : undefined,
  );
  const known = trips.filter((_, i) => asking[i]);
  if (!known.length) return undefined;
  const leaves = Math.min(...known.map((it) => ms(it.startTime)));
  const time = following?.aboard ? following.now : leaves;
  const query = queryOn(plan.query, undefined);
  query.set("time", iso(time));
  // (the way on the map isn't needed)
  query.set("detailedLegs", "false");
  query.set("detailedTransfers", "false");
  return {
    query: query.toString(),
    time,
    until: Math.min(untilOf(known), time + LONGEST),
    trips: trips.map((it, i) => {
      const ask = asking[i];
      return {
        ...(ask ? { ask } : {}),
        leaves: ms(it.startTime),
        minutes: it.duration / 60,
        transfers: it.transfers,
      };
    }),
    worth: changeWorth(known),
    ...(plan.deadline === undefined ? {} : { deadline: plan.deadline }),
    suggesting: !!following || trips.some((it) => it.recommended === true),
    ...(following ? { following: true as const } : {}),
    ...(following?.own ? { own: true as const } : {}),
    ...(following?.broken ? { broken: true as const } : {}),
    ...(following?.suggested ? { suggested: true as const } : {}),
    fromOffsets: withOwn(
      plan.fromOffsets,
      (following?.aboard ? [] : trips).flatMap(({ legs }, i): PlanOffset[] => {
        const stopId = asking[i]?.rides[0]?.fromStopId;
        const access = legs.slice(0, legs.findIndex(isRide));
        const duration = Math.round(access.reduce((sum, l) => sum + l.duration, 0));
        return stopId ? [{ stopId, duration, mode: "WALK" }] : [];
      }),
    ),
    toOffsets: withOwn(
      plan.toOffsets,
      asking.flatMap((ask): PlanOffset[] => {
        const stopId = ask?.rides.at(-1)?.toStopId;
        return ask && stopId ? [{ stopId, duration: ask.egress, mode: "WALK" }] : [];
      }),
    ),
  };
}

/** The chances of each trip, in the plan's order; undefined: MOTIS can't say them. */
export async function askForChances(
  of: ChancesOf,
  now: number,
  ask: AskForChances,
): Promise<TripChances[] | undefined> {
  const known = of.trips.flatMap((trip) => (trip.ask ? [{ trip, ask: trip.ask }] : []));
  const found = await ask(new URLSearchParams(of.query), {
    now: iso(Math.min(now, of.time)),
    until: iso(of.until),
    trips: known.map((k) => k.ask),
  });
  if (!found) return undefined;
  const rated = known.flatMap(({ trip }, i) => {
    const arrival = found[i];
    return arrival?.arrivals.length ? [{ trip, arrival }] : [];
  });
  const top = of.suggesting ? best(rated, of) : undefined;
  return of.trips.map((trip) => {
    const arrival = rated.find((r) => r.trip === trip)?.arrival;
    const likely = arrival && by(arrival, 0.5);
    const sure = arrival && by(arrival, SURE);
    return {
      ...(likely
        ? {
            chances: {
              likely,
              ...(sure ? { sure } : {}),
              ...(of.deadline === undefined ? {} : { inTime: inTime(arrival, of.deadline) }),
              ...(arrival.guessed ? { guessed: true as const } : {}),
            },
          }
        : {}),
      ...(trip === top ? { recommended: true as const } : {}),
    };
  });
}
