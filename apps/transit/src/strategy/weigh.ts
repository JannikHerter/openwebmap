import type { MotisItinerary } from "../motis.ts";
import { type Event, foresee, later, runsChance, type Seen, times, WEIGHTS } from "./delays.ts";
import { type Network, ridesOf, SAME_PLATFORM_S, type Vehicle, vehicleId } from "./network.ts";

/**
 * What to do at every stop of a small network when any vehicle may be late or not run, and when
 * one gets there then. Back from the destination: the expected arrival with each vehicle one could
 * sit in, where a missed change counts with its chance and with what is left then (Dibbelt, Strasser,
 * Wagner: Delay-Robust Journeys in Timetable Networks with Minimum Expected Arrival Time). A
 * port of apps/transit/replay/src/scan.rs, which was tried on real days. Times are seconds.
 */

/** Getting on once more has to win a minute. */
const BOARD_S = 60;
/** Nothing found: as if one arrived so much later than with anything that was. */
const LOST_S = 3600;
/** The distribution of the arrival: bins of two minutes, the last one is all that is later. */
const BIN_S = 120;
const BINS = 300;
const BEFORE_S = 1200;

/** One vehicle to take at a stop, or after a walk from it. */
interface Take {
  vehicle: string;
  /** Who gets there by then can catch it, as foreseen. */
  leave: number;
  walk: number;
  departs: Event;
  runs: number;
  /** Expected arrival at the destination. */
  value: number;
  /** The same for who waits for it, and takes what comes after it if it doesn't run. */
  rest: number;
  spread: Float64Array;
}

/** When one arrives with a connection, as long as it works out, and with the best way on when it doesn't. */
export interface Arrival {
  /** On average. */
  mean: number;
  /** By when one is there with this chance; undefined: that can't be said. */
  by: (chance: number) => number | undefined;
  /** The chance to be there by then. */
  chance: (deadline: number) => number;
}

interface Hop {
  vehicle: Vehicle;
  /** Index of the stop it leaves. */
  from: number;
  dep: number;
}

const seenOf = (v: Vehicle, late: number | undefined, now: number): Seen => ({
  kind: v.kind,
  country: v.country,
  // ("on time" before it has started says nothing yet)
  ...(v.live && late !== undefined && (v.starts <= now || late > 0)
    ? { late, since: Math.max(v.starts, now) }
    : { since: v.starts }),
});

export class Weighed {
  private readonly net: Network;
  private readonly now: number;
  private readonly lost: number;
  private readonly base: number;
  private readonly takes = new Map<string, Take[]>();
  /** The stops from which one gets to each stop on foot. */
  private readonly to = new Map<string, Map<string, number>>();

  /** `lost`: what not getting there counts as, if not an hour after everything else. */
  constructor(net: Network, now: number, lost?: number) {
    this.net = net;
    this.now = now;
    for (const [from, there] of net.walks)
      for (const [stop, s] of there) {
        const all = this.to.get(stop) ?? new Map<string, number>();
        this.to.set(stop, all.set(from, s));
      }
    const ends = [...net.vehicles.values()].flatMap((v) =>
      v.calls.flatMap((c) => {
        const [arr, on] = [c.arr ?? c.dep, net.egress.get(c.stop)];
        return arr !== undefined && on !== undefined && c.getsOff ? [arr + on] : [];
      }),
    );
    const [first, last] = [Math.min(...ends), Math.max(...ends)];
    this.base = first - BEFORE_S;
    this.lost = lost ?? Math.max(first + 2 * 3600, last) + LOST_S;
    this.back();
  }

  private arrival(v: Vehicle, i: number): number[] | undefined {
    const c = v.calls[i];
    const planned = c?.planned.arr ?? c?.planned.dep;
    if (!c || planned === undefined) return undefined;
    const late = c.arr === undefined ? undefined : c.arr - planned;
    return times(foresee(seenOf(v, late, this.now), planned, true), this.now);
  }

  private departure(v: Vehicle, i: number): Event | undefined {
    const c = v.calls[i];
    const planned = c?.planned.dep ?? c?.planned.arr;
    if (!c || planned === undefined) return undefined;
    const late = c.dep === undefined ? undefined : c.dep - planned;
    return foresee(seenOf(v, late, this.now), planned, false);
  }

  private back(): void {
    const hops: Hop[] = [];
    for (const vehicle of this.net.vehicles.values())
      vehicle.calls.slice(0, -1).forEach((c, from) => {
        const dep = c.dep ?? c.arr;
        if (dep !== undefined) hops.push({ vehicle, from, dep });
      });
    hops.sort((a, b) => b.dep - a.dep || b.from - a.from);
    /** For who sits in a vehicle, from the stop looked at last. */
    const aboard = new Map<string, { value: number; spread: Float64Array }>();
    for (const { vehicle, from } of hops) {
      const to = vehicle.calls[from + 1];
      const at = this.arrival(vehicle, from + 1);
      if (!to || !at) continue;
      let best = aboard.get(vehicle.id);
      if (to.getsOff) {
        const off = this.getOff(to.stop, at);
        if (off && (!best || off.value < best.value)) best = off;
      }
      if (!best) continue;
      aboard.set(vehicle.id, best);
      const c = vehicle.calls[from];
      const departs = this.departure(vehicle, from);
      if (!c?.getsOn || !departs) continue;
      for (const [stop, walk] of this.to.get(c.stop) ?? [[c.stop, SAME_PLATFORM_S] as const])
        this.offer(stop, {
          vehicle: vehicle.id,
          leave: departs.at - walk,
          walk,
          departs,
          runs: vehicle.live ? 1 : runsChance(vehicle),
          value: Math.min(best.value + BOARD_S, this.lost),
          rest: 0,
          spread: best.spread,
        });
    }
  }

  /** For who gets off at one of the times `at`: on foot to the destination, or with what leaves there. */
  private getOff(stop: string, at: number[]): { value: number; spread: Float64Array } | undefined {
    const spread = new Float64Array(BINS);
    const end = this.net.egress.get(stop);
    const onFoot =
      end === undefined
        ? Number.POSITIVE_INFINITY
        : at.reduce((sum, a, i) => sum + (WEIGHTS[i] ?? 0) * (a + end), 0);
    if (!this.takes.has(stop) && end === undefined) return undefined;
    const on = this.goOn(stop, at, WEIGHTS);
    if (on.value < onFoot) return on;
    at.forEach((a, i) => {
      this.add(spread, a + (end ?? 0), WEIGHTS[i] ?? 0);
    });
    return { value: onFoot, spread };
  }

  /** Expected arrival of who is at `stop` at one of the times `at`, without `gone`. */
  private goOn(
    stop: string,
    at: number[],
    weights: number[],
    gone?: string,
  ): { value: number; spread: Float64Array } {
    const spread = new Float64Array(BINS);
    let value = 0;
    at.forEach((a, i) => {
      const weight = weights[i] ?? 0;
      let left = weight;
      const takes = this.takes.get(stop) ?? [];
      for (let k = takes.length - 1; k >= 0 && left > 0; k--) {
        const take = takes[k];
        if (!take || take.vehicle === gone) continue;
        let p = this.catches(take, a + take.walk);
        if (left * (1 - p) < 0.005 * weight) p = 1;
        value += left * p * take.value;
        for (let b = 0; b < BINS; b++)
          spread[b] = (spread[b] ?? 0) + left * p * (take.spread[b] ?? 0);
        left *= 1 - p;
      }
      value += left * this.lost;
      spread[BINS - 1] = (spread[BINS - 1] ?? 0) + left;
    });
    return { value, spread };
  }

  private catches(take: Take, need: number): number {
    return take.departs.at + 2700 < need ? 0 : later(take.departs, need, this.now) * take.runs;
  }

  /**
   * Kept if it is better than to wait for what leaves later. What leaves later may not run: a
   * train that arrives earlier but mostly doesn't come is no reason to let the bus go.
   */
  private offer(stop: string, take: Take): void {
    const list = this.takes.get(stop) ?? [];
    this.takes.set(stop, list);
    // (the last one leaves first)
    const i =
      list.findLastIndex(
        (o) => o.leave > take.leave || (o.leave === take.leave && o.value >= take.value),
      ) + 1;
    let rest = list[i - 1]?.rest ?? this.lost;
    if (rest < take.value) return;
    const after = list.splice(i);
    for (const o of [take, ...after]) {
      if (o !== take && o.value > rest) continue;
      rest = o.runs * o.value + (1 - o.runs) * rest;
      list.push({ ...o, rest });
    }
  }

  private add(spread: Float64Array, at: number, weight: number): void {
    const b = Math.max(0, Math.min(BINS - 1, Math.floor((at - this.base) / BIN_S)));
    spread[b] = (spread[b] ?? 0) + weight;
  }

  /** When one gets there from a stop, with the best there is. `mean` counts getting on as a minute. */
  arrivalFrom(stop: string, at: number): Arrival {
    const { value, spread } = this.goOn(stop, [at], [1]);
    return { ...this.read(spread), mean: value };
  }

  /** With this connection as planned, for as long as its changes work out. */
  arrivalOf(it: MotisItinerary): Arrival | undefined {
    const rides = ridesOf(it).map((ride) => {
      const vehicle = this.net.vehicles.get(vehicleId(ride));
      const [on, off] = [ride[0]?.from, ride.at(-1)?.to];
      const time = (iso: unknown) => (typeof iso === "string" ? Date.parse(iso) / 1000 : -1);
      const from = vehicle?.calls.findIndex(
        (c) => c.stop === on?.stopId && c.planned.dep === time(on?.scheduledDeparture),
      );
      const to = vehicle?.calls.findIndex(
        (c) => c.stop === off?.stopId && c.planned.arr === time(off?.scheduledArrival),
      );
      return { vehicle, from: from ?? -1, to: to ?? -1 };
    });
    /** Who sits in the ride after the one looked at. */
    let next: { spread: Float64Array; departs: Event; vehicle: Vehicle; stop: string } | undefined;
    for (const { vehicle, from, to } of rides.reverse()) {
      const [on, off] = [vehicle?.calls[from], vehicle?.calls[to]];
      if (!vehicle || !on || !off) return undefined;
      const [at, departs] = [this.arrival(vehicle, to), this.departure(vehicle, from)];
      if (!at || !departs) return undefined;
      const spread = new Float64Array(BINS);
      at.forEach((a, i) => {
        const weight = WEIGHTS[i] ?? 0;
        if (!next) {
          this.add(spread, a + (this.net.egress.get(off.stop) ?? 0), weight);
          return;
        }
        const { departs, vehicle: onward } = next;
        const walk = this.net.walks.get(off.stop)?.get(next.stop) ?? SAME_PLATFORM_S;
        const runs = onward.live ? 1 : runsChance(onward);
        const p = later(departs, a + walk, this.now) * runs;
        const missed = this.goOn(off.stop, [a], [weight * (1 - p)], onward.id).spread;
        for (let b = 0; b < BINS; b++)
          spread[b] = (spread[b] ?? 0) + weight * p * (next.spread[b] ?? 0) + (missed[b] ?? 0);
      });
      next = { spread, departs, vehicle, stop: on.stop };
    }
    if (!next) return undefined;
    // the first one may not run either
    const { spread, departs, vehicle, stop } = next;
    const runs = vehicle.live ? 1 : runsChance(vehicle);
    if (runs < 1) {
      const at = departs.at - SAME_PLATFORM_S;
      const other = this.goOn(stop, [at], [1 - runs], vehicle.id).spread;
      for (let b = 0; b < BINS; b++) spread[b] = runs * (spread[b] ?? 0) + (other[b] ?? 0);
    }
    return this.read(spread);
  }

  private read(spread: Float64Array): Arrival {
    const all = spread.reduce((a, b) => a + b, 0);
    const until = (b: number) => this.base + (b + 1) * BIN_S;
    return {
      mean: spread.reduce((sum, p, b) => sum + (p / all) * (until(b) - BIN_S / 2), 0),
      by: (chance) => {
        let sum = 0;
        for (let b = 0; b < BINS - 1; b++) {
          const p = (spread[b] ?? 0) / all;
          // (inside the bin in proportion)
          if (sum + p >= chance) return until(b) - BIN_S + (BIN_S * (chance - sum)) / p;
          sum += p;
        }
        return undefined;
      },
      chance: (deadline) => {
        const at = (deadline - this.base) / BIN_S;
        return spread.reduce((sum, p, b) => sum + (p / all) * Math.max(0, Math.min(1, at - b)), 0);
      },
    };
  }
}
