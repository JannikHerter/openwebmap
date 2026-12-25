import data from "./delay-curves.json" with { type: "json" };

/**
 * How late vehicles are: measured in Switzerland and for trains in Germany, guessed elsewhere, as
 * `lateChance` in changes.ts. A port of apps/transit/replay/src/model.rs, which was tried on real
 * days. Times are seconds since 1970.
 */

export type Kind = "long" | "fast" | "suburban" | "regional" | "tram" | "bus" | "subway";

/** What is known of a vehicle now. */
export interface Seen {
  kind: Kind;
  /** ISO code in lower case. */
  country?: string | undefined;
  /** Seconds it is late now; undefined: nobody knows, or it hasn't started. */
  late?: number | undefined;
  /** When it starts by the timetable; if it is on its way: about now. */
  since: number;
}

/** An arrival or departure to come. */
export interface Event {
  /** When it is, as late as the vehicle is now. */
  at: number;
  curve: Curve;
}

interface Curve {
  /** The chance that it is at least `POINTS[i]` seconds later than `Event.at`. */
  tail: number[];
  /** Likely values of it, ascending, with the weights of `WEIGHTS`. */
  atoms: number[];
}

const POINTS = data.minutes.map((m) => m * 60);
const LAST = POINTS.at(-1) ?? 0;
/** The arrival as a few possible times: the middle of each of these parts of its distribution. */
const CUTS = [0, 0.15, 0.35, 0.55, 0.72, 0.85, 0.93, 0.975, 1];
export const WEIGHTS = CUTS.slice(1).map((c, i) => c - (CUTS[i] ?? 0));
const MIDDLES = CUTS.slice(1).map((c, i) => 1 - (c + (CUTS[i] ?? 0)) / 2);

/** [chance to be late at all, minutes in which what is left of it falls to a third]. */
const GUESS: Record<Kind, [number, number]> = {
  long: [0.65, 12],
  fast: [0.35, 5],
  suburban: [0.35, 5],
  regional: [0.35, 5],
  tram: [0.3, 4],
  bus: [0.3, 4],
  subway: [0.3, 4],
};

type Measured = Partial<Record<Kind, { runs: number; curves: number[][] }>>;
const COUNTRIES = data.countries as Record<string, Measured>;
const measuredFor = (v: Pick<Seen, "kind" | "country">) => COUNTRIES[v.country ?? ""]?.[v.kind];

/** Whether this kind of vehicle was measured where it runs. */
export const isMeasured = (v: Seen) => !!measuredFor(v);

/** The chance that it runs at all, when nobody has said anything about it. */
export const runsChance = (v: Pick<Seen, "kind" | "country">) => measuredFor(v)?.runs ?? 1;

function curve(tail: number[]): Curve {
  const atoms = MIDDLES.map((want) => {
    const i = tail.findIndex((p) => p < want);
    if (i < 0) return LAST;
    if (i === 0) return POINTS[0] ?? 0;
    const [hi, lo, from, to] = [tail[i - 1], tail[i], POINTS[i - 1], POINTS[i]] as number[];
    return from === undefined || to === undefined || hi === undefined || lo === undefined
      ? 0
      : from + ((hi - want) / (hi - lo)) * (to - from);
  });
  return { tail, atoms };
}

const known = new Map<string, Curve>();

function cached(key: string, make: () => Curve): Curve {
  let c = known.get(key);
  if (!c) {
    c = make();
    known.set(key, c);
  }
  return c;
}

const bucket = (limits: number[], v: number) => {
  const i = limits.findIndex((l) => v <= l);
  return i < 0 ? limits.length : i;
};

/** Who is early waits for the time of departure. */
const fromNow = (late: number, arrival: boolean) => (arrival ? late : Math.max(0, late));

export function foresee(v: Seen, planned: number, arrival: boolean): Event {
  const at = planned + fromNow(v.late ?? 0, arrival);
  const measured = measuredFor(v);
  if (!measured) {
    const key = `${v.kind} ${arrival}`;
    const [some, fade] = GUESS[v.kind];
    const late = (s: number) => (s <= 0 ? 1 : arrival ? some * Math.exp(-s / 60 / fade) : 0);
    return { at, curve: cached(key, () => curve(POINTS.map(late))) };
  }
  const row = v.late === undefined ? 0 : 1 + bucket(data.late, v.late);
  const cell =
    (row * (data.ahead.length + 1) + bucket(data.ahead, planned - v.since)) * 2 + Number(arrival);
  const make = () => {
    const [ones = 0, ...rest] = measured.curves[cell] ?? [];
    const tail = POINTS.map((_, i) => (i < ones ? 1 : (rest[i - ones] ?? 0) / 1000));
    return curve(tail);
  };
  return { at, curve: cached(`${v.country} ${v.kind} ${cell}`, make) };
}

/** The chance that the event happens at `y` or later; it hasn't by `now`. */
export function later(e: Event, y: number, now: number): number {
  if (y <= now) return 1;
  const chance = (t: number) => {
    const x = t - e.at;
    const i = POINTS.findIndex((p) => p >= x);
    const { tail } = e.curve;
    if (i === 0) return 1;
    if (i < 0) return (tail.at(-1) ?? 0) / 2;
    const [hi, lo, from, to] = [tail[i - 1], tail[i], POINTS[i - 1], POINTS[i]] as number[];
    if (hi === undefined || lo === undefined || from === undefined || to === undefined) return 0;
    return hi + ((lo - hi) * (x - from)) / (to - from);
  };
  const [p, all] = [chance(y), chance(now)];
  return all < 0.01 ? Math.exp(-(y - now) / 900) : Math.min(1, p / all);
}

/** Likely times of it, ascending. */
export const times = (e: Event, now: number): number[] =>
  e.curve.atoms.map((d) => Math.max(now, e.at + d));
