import { countryAt } from "@openwebmap/shared/countries";
import risk from "./change-risk.json" with { type: "json" };
import type { Departure, MotisItinerary, MotisLeg, PlanOffset } from "./motis.ts";

/**
 * What missing a change costs, and which connection to suggest because of it. MOTIS looks at
 * departure, arrival and the number of changes only: a trip with five changes of 6 minutes
 * is as good to it as a direct one a little later, and it doesn't say what happens when one
 * of them fails. Here every change gets the way on to the destination if its train is missed
 * (any line, not the next one of the same), and the trips are weighed with it.
 * docs/data-sources/transit.md, "Missed changes".
 */

/** On the ride that may be missed. */
export interface IfMissed {
  /** Worth a warning in the list of connections: alone, or as the worst of several (RISKY_MIN). */
  risky: boolean;
  /**
   * Nobody gets there in time any more: planned to arrive before midnight and now after it, or
   * planned between 0:00 and 5:00 and now an hour later or more. With a ticket for local
   * transport only one may then go on by any other means in Germany (§ 11 EVO).
   */
  stranded?: "midnight" | "night";
  /** The way on from this stop, without shapes. None: there is no way on within a day. */
  itinerary?: MotisItinerary;
}

/**
 * The search for the ways on from several stops at once; their trips start there, not with a walk.
 * `undefined`: there was no time for this one.
 */
export type SearchOn = (
  query: URLSearchParams,
  departures: Departure[],
) => Promise<Array<MotisItinerary[] | undefined>>;

const MIN = 60_000;
const ms = (iso: string) => Date.parse(iso);

/** Looked at per plan: a list of five connections has five to ten changes that can go wrong. */
const MAX_CHANGES = 12;
/** A change that fails less often than this isn't looked at: each search costs the server. */
const MIN_CHANCE = 0.03;
/** Minutes after the trip's own arrival in which a way on is looked for first. */
const FIRST_LOOK_MIN = 120;
/** To another platform after missing a train; the search starts everywhere in the station. */
const OTHER_PLATFORM_S = 120;
/** What a lost connection counts at most, also with no way on at all. */
const MAX_LOSS_MIN = 240;

/** The kinds of vehicles delays were measured for, by MOTIS' mode. */
const KIND: Record<string, string> = {
  HIGHSPEED_RAIL: "long",
  LONG_DISTANCE: "long",
  NIGHT_RAIL: "long",
  REGIONAL_FAST_RAIL: "fast",
  REGIONAL_RAIL: "regional",
  RAIL: "regional",
  SUBURBAN: "suburban",
  TRAM: "tram",
  BUS: "bus",
  SUBWAY: "subway",
};
/** Per country, arriving and onward kind: % of changes that fail, by minutes to spare. */
const MEASURED: Record<string, Record<string, Record<string, number[]>>> = risk.percent;

/**
 * How likely a ride arrives so late that the next one is missed, with `slackMin` to spare.
 * Measured in Switzerland and for trains in Germany (`country`: whose delays the arriving one has,
 * ISO code in lower case), guessed elsewhere. docs/data-sources/transit.md, "Missed changes".
 */
export function lateChance(
  mode: string,
  slackMin: number,
  { country, onto }: { country?: string; onto?: string } = {},
): number {
  const slack = Math.max(0, slackMin);
  const kind = KIND[mode] ?? "";
  const measured = MEASURED[country ?? ""]?.[kind];
  // (onto a kind that wasn't measured, a German bus: as onto a regional train, which mostly leaves on time)
  const curve = measured?.[KIND[onto ?? ""] ?? ""] ?? measured?.regional;
  if (curve) return between(curve, slack) / 100;
  const [some, fade] =
    kind === "long" || mode === "COACH" || mode === "AIRPLANE"
      ? [0.65, 12]
      : kind === "fast" || kind === "regional" || kind === "suburban"
        ? [0.35, 5]
        : [0.3, 4];
  return some * Math.exp(-slack / fade);
}

/** The value of `curve` at `slack` minutes, on the line between its points; after the last one it stays. */
function between(curve: number[], slack: number): number {
  const at = risk.minutes.findIndex((m) => m >= slack);
  const [last, before, after] = [curve.at(-1) ?? 0, curve[at - 1], curve[at]];
  if (after === undefined) return last;
  const [from, to] = [risk.minutes[at - 1], risk.minutes[at]];
  if (before === undefined || from === undefined || to === undefined) return after;
  return before + ((after - before) * (slack - from)) / (to - from);
}

/** A change between two vehicles of a trip. */
interface Change {
  /** Index of the ride that may be missed. */
  ride: number;
  arriving: MotisLeg;
  onward: MotisLeg;
  /** When the trip arrives. */
  end: string;
  /** Minutes left after the walk to the other platform or stop. */
  slackMin: number;
}

/** Regional trains that stop less often are late more often, and MOTIS has one mode for both. */
const FAST = /^(IRE?|RE|RRX|MEX|FEX|PE)(?![A-Z])/;
const modeOf = (l: MotisLeg) =>
  l.mode === "REGIONAL_RAIL" && FAST.test(l.displayName ?? "") ? "REGIONAL_FAST_RAIL" : l.mode;

/** Behind a border a train is as late as where it comes from for that long (Basel, ../replay). */
const BEHIND_BORDER_MIN = 60;

/**
 * Whose delays the arriving vehicle has: of the country in which it was an hour before, as far as
 * we know its way, if they were measured there. Else where one changes. By where the stops are:
 * MOTIS' `tz` is the feed's, "Europe/Berlin" also in Switzerland.
 */
function delaysOf(arriving: MotisLeg): string | undefined {
  const { from, to, intermediateStops = [], startTime } = arriving;
  // (before it leaves the last stop on the way, as MOTIS' search for the chances reckons)
  const by = ms(intermediateStops.at(-1)?.departure ?? startTime) - BEHIND_BORDER_MIN * MIN;
  const before = intermediateStops.findLast((s) => s.departure && ms(s.departure) <= by) ?? from;
  const country = countryAt([before.lon, before.lat]);
  const kind = KIND[modeOf(arriving)] ?? "";
  return MEASURED[country ?? ""]?.[kind] ? country : countryAt([to.lon, to.lat]);
}

const chanceOf = ({ arriving, onward, slackMin }: Change): number =>
  lateChance(modeOf(arriving), slackMin, { country: delaysOf(arriving), onto: modeOf(onward) });
const runs = (it: MotisItinerary) => !it.legs.some((l) => l.cancelled === true);
const isRide = (l: MotisLeg) => !!l.tripId;

/** Only wheelchair plans get walk warnings from `withoutSteps`. Known steps are worse than
 * an unchecked walk when deciding which trips with extra changes to leave out. */
function walkWarning(it: MotisItinerary) {
  if (it.legs.some((l) => l.steps)) return 2;
  return it.legs.some((l) => l.stepsUnchecked) ? 1 : 0;
}

export const stepFree = (it: MotisItinerary) => walkWarning(it) === 0;

export function changesOf(it: MotisItinerary): Change[] {
  const out: Change[] = [];
  let arriving: MotisLeg | undefined;
  let between = 0;
  it.legs.forEach((leg, ride) => {
    if (!isRide(leg)) {
      between += leg.duration;
      return;
    }
    // (interlined: the same vehicle under another number, nothing to miss)
    if (arriving && leg.interlineWithPreviousLeg !== true) {
      const slackMin = (ms(leg.startTime) - ms(arriving.endTime)) / MIN - between / 60;
      out.push({ ride, arriving, onward: leg, end: it.endTime, slackMin });
    }
    arriving = leg;
    between = 0;
  });
  return out;
}

/** Everywhere in the station: MOTIS starts at a platform and the ones below a station's id. */
export function stationOffsets({
  arriving,
  onward,
}: Pick<Change, "arriving" | "onward">): PlanOffset[] {
  const out = new Map<string, PlanOffset>();
  const add = (stopId: unknown, duration: number) => {
    if (typeof stopId === "string" && stopId.trim() && !out.has(stopId))
      out.set(stopId, { stopId, duration, mode: "WALK" });
  };
  add(onward.from.stopId, 0);
  for (const p of [onward.from, arriving.to]) {
    add(p.parentId, OTHER_PLATFORM_S);
    add(p.stopId, OTHER_PLATFORM_S);
  }
  return [...out.values()];
}

/** The trip without what only the map needs: a plan has a dozen of them. */
function compact(it: MotisItinerary): MotisItinerary {
  const legs =
    it.legs[0]?.from.name === "START" && !it.legs[0].from.stopId ? it.legs.slice(1) : it.legs;
  const start = legs[0]?.startTime ?? it.startTime;
  return {
    ...it,
    startTime: start,
    duration: Math.round((ms(it.endTime) - ms(start)) / 1000),
    legs: legs.map(({ intermediateStops: _, alerts: _a, ...leg }) => ({
      ...leg,
      legGeometry: { points: "", precision: 6, length: 0 },
    })),
  };
}

/**
 * The way on after each missed ride, by `missedKey`: trips of one plan share many. `null`:
 * there is none. A ride that isn't in it wasn't looked at, or the search failed.
 */
export type WaysOn = Map<string, MotisItinerary | null>;

/** Ways on looked for before all trips of the plan are known, and what each was looked for with. */
export interface WaysAhead {
  /** By `missedKey`, see `askedFor`. */
  asked: Map<string, string>;
  ways: Promise<WaysOn>;
}

/** All that a search for a way on depends on, within a plan. */
const askedFor = (change: Change) => `${change.end} ${JSON.stringify(stationOffsets(change))}`;

/** Starts looking for the ways on of trips that will probably be in the plan. */
export function waysAhead(
  trips: MotisItinerary[],
  query: URLSearchParams,
  search: SearchOn,
  signal: AbortSignal,
): WaysAhead {
  const asked = new Map([...changesToLookAt(trips)].map(([key, c]) => [key, askedFor(c)]));
  return { asked, ways: findWaysOn(trips, query, search, signal) };
}

/** The changes of a plan's trips that are worth a search, by `missedKey`. */
function changesToLookAt(trips: MotisItinerary[]): Map<string, Change> {
  const missed = new Map<string, Change>();
  // The likeliest to fail first: five connections by regional trains only have up to 20 changes,
  // more than are looked at
  const all = trips.flatMap(changesOf).sort((a, b) => chanceOf(b) - chanceOf(a));
  for (const change of all) {
    const key = missedKey(change.onward);
    if (missed.has(key)) continue;
    if (chanceOf(change) >= MIN_CHANCE && missed.size < MAX_CHANGES) missed.set(key, change);
  }
  return missed;
}

/**
 * Looks for the way on after each change of `trips` that may fail. What fails or isn't done when
 * `signal` ends stays out: the connections themselves are right either way.
 */
export async function findWaysOn(
  trips: MotisItinerary[],
  query: URLSearchParams,
  search: SearchOn,
  signal: AbortSignal,
  /** What it found isn't looked for again. */
  ahead?: WaysAhead,
): Promise<WaysOn> {
  const ways: WaysOn = new Map();
  const missed = changesToLookAt(trips);
  /** The changes without a way on (that arrives at most `later` minutes after the trip itself). */
  const without = async (changes: Array<[string, Change]>, later?: number) => {
    if (!changes.length || signal.aborted) return [];
    const departures = changes.map(([, change]) => departureAfter(change, later));
    const found = await search(queryOn(query, changes[0]?.[1].onward), departures);
    return changes.filter(([key], i) => {
      const way = soonest(found[i] ?? []);
      if (way) ways.set(key, compact(way));
      return found[i]?.length === 0;
    });
  };
  const look = async (changes: Array<[string, Change]>) => {
    // there almost always is one that isn't much later: far less work than without a limit
    const late = await without(changes, FIRST_LOOK_MIN);
    for (const [key] of await without(late)) ways.set(key, null);
  };
  const isAhead = ([key, change]: [string, Change]) => ahead?.asked.get(key) === askedFor(change);
  const takeOver = async () => {
    const known = await ahead?.ways;
    const failed = [...missed].filter(isAhead).filter(([key]) => {
      const way = known?.get(key);
      if (way !== undefined) ways.set(key, way);
      return way === undefined;
    });
    await look(failed);
  };
  const ended = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const failed = () => undefined; // (what is known by then counts)
  await Promise.race([
    Promise.all([
      look([...missed].filter((m) => !isAhead(m))).catch(failed),
      takeOver().catch(failed),
    ]),
    ended,
  ]);
  return ways;
}

const missedKey = (onward: MotisLeg) =>
  `${onward.tripId}\u0000${onward.from.stopId}\u0000${onward.startTime}`;

/** The plan's query for the ways on: the same options, but not its page. */
export function queryOn(query: URLSearchParams, onward: MotisLeg | undefined): URLSearchParams {
  const q = new URLSearchParams(query);
  for (const p of ["pageCursor", "searchWindow", "numItineraries", "numLegAlternatives"])
    q.delete(p);
  // (MOTIS wants a place; where each departure starts is up to its stops)
  if (onward) q.set("fromPlace", `${onward.from.lat},${onward.from.lon}`);
  q.set("arriveBy", "false");
  // one departure time instead of an hour of them: a third of the work
  q.set("timetableView", "false");
  return q;
}

function departureAfter(change: Change, later: number | undefined): Departure {
  const left = ms(change.onward.startTime) + MIN;
  return {
    time: new Date(left).toISOString(),
    maxTravelTime:
      later === undefined ? undefined : Math.ceil((ms(change.end) - left) / MIN) + later,
    fromOffsets: stationOffsets(change),
  };
}

/** The soonest there; a change more for less than 5 minutes isn't worth it. */
function soonest(found: MotisItinerary[]): MotisItinerary | undefined {
  const cost = (it: MotisItinerary) => ms(it.endTime) + it.transfers * 5 * MIN;
  return found.reduce<MotisItinerary | undefined>(
    (a, b) => (a && cost(a) <= cost(b) ? a : b),
    undefined,
  );
}

/** Minutes later at the destination when this change fails; undefined: not looked at. */
function lossMin(it: MotisItinerary, change: Change, ways: WaysOn): number | undefined {
  const way = ways.get(missedKey(change.onward));
  if (way === undefined) return undefined;
  if (way === null) return MAX_LOSS_MIN;
  return Math.min(MAX_LOSS_MIN, Math.max(0, (ms(way.endTime) - ms(it.endTime)) / MIN));
}

/**
 * Worth a warning: what the missed changes of a trip cost on average, in minutes, counting only
 * those that cost half an hour or more. Together, not each on its own: by regional trains only
 * three changes of 3, 8 and 10 minutes lose an hour in one of four trips, none of them does
 * alone. One that hardly ever fails counts too when there is no way on before the next day.
 */
const RISKY_MIN = 10;
const COSTLY_LOSS_MIN = 30;
/** A loss that wasn't looked at. */
const UNKNOWN_LOSS_MIN = 30;

/** The minutes missed changes cost on average. */
export function expectedLoss(it: MotisItinerary, ways: WaysOn): number {
  return changesOf(it).reduce(
    (sum, c) => sum + chanceOf(c) * (lossMin(it, c, ways) ?? UNKNOWN_LOSS_MIN),
    0,
  );
}

/** Minutes a change is worth, beyond its risk: 5 in town, 25 on a trip of 5 hours or more. */
export function changeWorth(trips: MotisItinerary[]): number {
  const shortest = Math.min(...trips.map((it) => it.duration / 60));
  return Math.min(25, Math.max(5, shortest * 0.08));
}

export interface Weighed {
  it: MotisItinerary;
  lossMin: number;
  /** Minutes: how late it arrives (how early it leaves), how long it takes, changes, risk. */
  cost: number;
}

/** What each trip costs a passenger; the least is the one to suggest. */
export function weigh(trips: MotisItinerary[], ways: WaysOn, arriveBy: boolean): Weighed[] {
  const worth = changeWorth(trips);
  return trips.map((it) => {
    const loss = expectedLoss(it, ways);
    const when = (arriveBy ? -ms(it.startTime) : ms(it.endTime)) / MIN;
    return {
      it,
      lossMin: loss,
      cost: when + 0.25 * (it.duration / 60) + it.transfers * worth + loss,
    };
  });
}

/**
 * Without the trips that change more often for next to nothing: another one with fewer changes
 * and no more risk leaves and arrives within half of what the changes are worth.
 */
export function withoutPointlessChanges(weighed: Weighed[]): Weighed[] {
  const worth = changeWorth(weighed.map((w) => w.it)) / 2;
  return weighed.filter(
    (b) =>
      !weighed.some((a) => {
        const fewer = b.it.transfers - a.it.transfers;
        const longer =
          Math.max(0, ms(b.it.startTime) - ms(a.it.startTime)) +
          Math.max(0, ms(a.it.endTime) - ms(b.it.endTime));
        return (
          fewer > 0 &&
          a.lossMin <= b.lossMin &&
          longer / MIN <= fewer * worth &&
          runs(a.it) &&
          walkWarning(a.it) <= walkWarning(b.it)
        );
      }),
  );
}

const clocks = new Map<string, Intl.DateTimeFormat>();

/** "2026-12-28 23:59" in a time zone: a day and an hour that can be compared as text. */
function localTime(at: number, timeZone: string): string {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
    clocks.set(timeZone, clock);
  }
  return clock.format(at);
}

/** See `IfMissed.stranded`. `way` null: there is no way on within a day. */
function stranded(it: MotisItinerary, way: MotisItinerary | null): IfMissed["stranded"] {
  // MOTIS names the time zone of every stop, but not of the destination
  const tz = it.legs.findLast(isRide)?.to.tz;
  if (typeof tz !== "string" || !tz) return undefined;
  const planned = ms(it.legs.at(-1)?.scheduledEndTime ?? it.endTime);
  const end = way ? ms(way.endTime) : Number.POSITIVE_INFINITY;
  // (a trip that arrives at 0:00 still arrives on the day before)
  const local = localTime(planned - 1, tz);
  if (local.slice(11) < "05:00") return end - planned >= 60 * MIN ? "night" : undefined;
  const sameDay = way && localTime(end - 1, tz).slice(0, 10) === local.slice(0, 10);
  return sameDay ? undefined : "midnight";
}

/** The trip with what happens at each missed change on the ride that would be missed. */
export function withWaysOn(it: MotisItinerary, ways: WaysOn): MotisItinerary {
  const legs = [...it.legs];
  const looked = changesOf(it).flatMap((change) => {
    const loss = lossMin(it, change, ways);
    if (loss === undefined) return [];
    return [{ change, costs: loss >= COSTLY_LOSS_MIN ? loss * chanceOf(change) : 0 }];
  });
  const together = looked.reduce((sum, { costs }) => sum + costs, 0);
  const worst = Math.max(...looked.map(({ costs }) => costs));
  for (const { change, costs } of looked) {
    const way = ways.get(missedKey(change.onward));
    const late = way === undefined ? undefined : stranded(it, way);
    const ifMissed: IfMissed = {
      risky: costs >= RISKY_MIN || (together >= RISKY_MIN && costs === worst),
      ...(late ? { stranded: late } : {}),
      ...(way ? { itinerary: way } : {}),
    };
    legs[change.ride] = { ...change.onward, ifMissed };
  }
  return { ...it, legs };
}

/**
 * The trips of a plan with their ways on, without the pointless ones, and on the first page
 * one marked `recommended`.
 */
export async function suggest(
  trips: MotisItinerary[],
  o: {
    query: URLSearchParams;
    arriveBy: boolean;
    firstPage: boolean;
    search: SearchOn;
    /** What isn't known when it ends stays out of the answer. */
    signal: AbortSignal;
    ahead?: WaysAhead | undefined;
  },
): Promise<MotisItinerary[]> {
  const ways = await findWaysOn(trips, o.query, o.search, o.signal, o.ahead);
  return suggestBy(trips, ways, o);
}

/** `suggest` with what is known. Without the ways on it guesses what a missed change costs. */
export function suggestBy(
  trips: MotisItinerary[],
  ways: WaysOn,
  o: { arriveBy: boolean; firstPage: boolean },
): MotisItinerary[] {
  const kept = withoutPointlessChanges(weigh(trips, ways, o.arriveBy));
  const usable = kept.filter(({ it }) => runs(it) && stepFree(it));
  const best = Math.min(...usable.map((w) => w.cost));
  const top = o.firstPage && kept.length > 1 ? usable.find((w) => w.cost === best) : undefined;
  return kept.map((w) => ({
    ...withWaysOn(w.it, ways),
    ...(w === top ? { recommended: true } : {}),
  }));
}
