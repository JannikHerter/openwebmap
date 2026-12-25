import { distanceM, type LatLon } from "./geo.ts";
import type { Motis } from "./motis.ts";
import { PlanError, raceAbort } from "./plan.ts";

/**
 * MOTIS' searches at once, and those for far trips among them. Each takes memory while it runs:
 * with far trips MOTIS' heap peaked at 0.5 GB with 4 at once, 0.7 with 8 and 0.8 with 15; before
 * nigiri-search.patch at 1.2, 2.1 and 2.7 GB. More than 4 hardly got more done (on 12 cores).
 * 4 far ones: as many as one plan asks for at once (changes.ts), and 2 more for trips in cities.
 * docs/data-sources/transit.md#how-many-searches-at-once
 */
export const MAX_SEARCHES = 6;
export const MAX_FAR_SEARCHES = 4;

/** Trips inside a city or to the next one, and those across a country. */
export type Reach = "near" | "far";

/** From here a trip is "far": a search takes MOTIS some ten times as long as one in a city. */
const FAR_M = 50_000;

export const reachOf = (from: LatLon, to: LatLon): Reach =>
  distanceM(from, to) < FAR_M ? "near" : "far";

interface Waiting {
  reach: Reach;
  start: () => void;
}

/**
 * Lets `max` work at once; the others wait in line. Far and near trips can't take each other's
 * last places: of the `max` at most `maxFar` are far, and one is always left for a far one. More
 * than `queue` waiting of one kind are refused.
 */
export class Line {
  private readonly room: Record<Reach, number>;
  private readonly active: Record<Reach, number> = { near: 0, far: 0 };
  private waiting: Waiting[] = [];
  private readonly max: number;
  private readonly queue: number;

  constructor(max: number, maxFar: number, queue = Number.POSITIVE_INFINITY) {
    this.max = max;
    this.queue = queue;
    this.room = { near: Math.max(1, max - 1), far: Math.min(max, Math.max(1, maxFar)) };
  }

  /** How many work and wait now (/health). */
  status(): { active: number; waiting: number } {
    return { active: this.active.near + this.active.far, waiting: this.waiting.length };
  }

  /**
   * Resolves with the function that leaves the place again, once there is one. Fails with "busy"
   * (503) when too many wait or it is `until` (epoch ms, or Infinity), and with the signal's reason when that
   * ends: who has gone away doesn't stay in line.
   */
  async enter(reach: Reach, until: number, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (!this.hasRoom(reach)) await this.wait(reach, until, signal);
    else this.active[reach]++;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.active[reach]--;
      this.next();
    };
  }

  private hasRoom(reach: Reach): boolean {
    return this.active.near + this.active.far < this.max && this.active[reach] < this.room[reach];
  }

  private wait(reach: Reach, until: number, signal?: AbortSignal): Promise<void> {
    const ms = until - Date.now();
    if (ms <= 0 || this.waiting.filter((w) => w.reach === reach).length >= this.queue)
      return Promise.reject(new PlanError(503, "busy"));
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const me: Waiting = {
        reach,
        start: () => {
          done();
          resolve();
        },
      };
      const giveUp = (reason: unknown) => {
        done();
        this.waiting = this.waiting.filter((w) => w !== me);
        reject(reason);
      };
      const onAbort = () => giveUp(signal?.reason);
      const timer = Number.isFinite(ms)
        ? setTimeout(() => giveUp(new PlanError(503, "busy")), ms)
        : undefined;
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(me);
    });
  }

  /** The place goes to whoever has waited longest of those there is room for. */
  private next(): void {
    const i = this.waiting.findIndex((w) => this.hasRoom(w.reach));
    const [first] = i < 0 ? [] : this.waiting.splice(i, 1);
    if (!first) return;
    // taken here, not when the one waiting goes on: nobody may come in between
    this.active[first.reach]++;
    first.start();
  }
}

/**
 * `motis` for one plan: each of its searches, also those the plan starts by itself for better
 * trips, takes a place in the line of its own and gives it back when it is done. None is held
 * while waiting for another, so plans can't lock each other out.
 */
export function inLine(motis: Motis, line: Line, reach: Reach, until: number): Motis {
  const plan: Motis["plan"] = async (query, from, to, signal) => {
    const leave = await line.enter(reach, until, signal);
    // MOTIS goes on searching when its client is gone: the place is taken until it answers
    const found = motis.plan(query, from, to);
    found.then(leave, leave);
    return signal ? raceAbort(found, signal) : found;
  };
  return Object.assign(Object.create(motis) as Motis, { plan });
}
