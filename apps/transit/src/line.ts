import { distanceM, type LatLon } from "./geo.ts";
import type { Turn } from "./motis.ts";
import { PlanError, raceAbort } from "./plan.ts";

/**
 * MOTIS' searches at once, and those for far trips among them. MOTIS runs one per core, and the
 * server has 8: two stay free for departure boards, trip details and live delays, and of the 6 two
 * for trips in cities while far ones wait. More hardly get more done: 101 far searches took 14 s
 * with 4 at once, 12 s with 8 and 10 s with 15 (on 12 cores), each of them longer.
 * While eight far trips are being planned, one in a city takes 1.0 s (median), without a limit 4.6 s.
 * It also bounds MOTIS' heap: it peaked at 0.5, 0.7 and 0.8 GB then. All missed changes of a plan
 * are one search here; MOTIS limits their threads itself.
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

/** Whose work it is, and how much of this kind the client may have in the line, working or waiting. */
export interface Owner {
  client: string;
  kind?: string;
  most?: number | undefined;
}

interface Work {
  reach: Reach;
  owner: Owner | undefined;
}

interface Waiting extends Work {
  start: () => void;
  refuse: () => void;
}

/**
 * Lets `max` work at once; the others wait in line. Far and near trips can't take each other's
 * last places: of the `max` at most `maxFar` are far, and one is always left for a far one. More
 * than `queue` waiting of one kind are refused. A client whose work is done lets another one's go
 * first, so nobody waits behind all that one client has asked for.
 */
export class Line {
  private readonly room: Record<Reach, number>;
  private readonly active: Record<Reach, number> = { near: 0, far: 0 };
  private waiting: Waiting[] = [];
  private readonly working = new Set<Work>();
  private readonly max: number;
  private readonly queue: number;

  constructor(max: number, maxFar: number, queue = Number.POSITIVE_INFINITY) {
    this.max = max;
    this.queue = queue;
    this.room = { near: Math.max(1, max - 1), far: Math.max(1, Math.min(max - 1, maxFar)) };
  }

  /** How many work and wait now (/health). */
  status(): { active: number; waiting: number } {
    return { active: this.active.near + this.active.far, waiting: this.waiting.length };
  }

  /**
   * Resolves with the function that leaves the place again, once there is one. Fails with "busy"
   * (503) when too many wait or it is `until` (epoch ms, or Infinity), and with the signal's reason when that
   * ends: who has gone away doesn't stay in line. Who has `owner.most` of the kind in the line already gets
   * this one in for the oldest of them waiting, which is refused.
   */
  async enter(
    reach: Reach,
    until: number,
    signal?: AbortSignal,
    owner?: Owner,
  ): Promise<() => void> {
    signal?.throwIfAborted();
    if (owner?.most) this.makeRoomFor(owner, owner.most);
    const work = this.hasRoom(reach)
      ? this.begin({ reach, owner })
      : await this.wait(reach, until, signal, owner);
    return () => {
      if (!this.working.delete(work)) return;
      this.active[reach]--;
      this.next(owner?.client);
    };
  }

  private begin(work: Work): Work {
    this.active[work.reach]++;
    this.working.add(work);
    return work;
  }

  private makeRoomFor({ client, kind }: Owner, most: number): void {
    const same = (w: Work) => w.owner?.client === client && w.owner.kind === kind;
    const waiting = this.waiting.filter(same);
    if (waiting.length + [...this.working].filter(same).length < most) return;
    if (!waiting[0]) throw new PlanError(503, "busy");
    waiting[0].refuse();
  }

  private hasRoom(reach: Reach): boolean {
    return this.active.near + this.active.far < this.max && this.active[reach] < this.room[reach];
  }

  private wait(
    reach: Reach,
    until: number,
    signal: AbortSignal | undefined,
    owner: Owner | undefined,
  ): Promise<Work> {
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
        owner,
        start: () => {
          done();
          resolve(me);
        },
        refuse: () => giveUp(new PlanError(503, "busy")),
      };
      const giveUp = (reason: unknown) => {
        done();
        this.waiting = this.waiting.filter((w) => w !== me);
        reject(reason);
      };
      const onAbort = () => giveUp(signal?.reason);
      const timer = Number.isFinite(ms) ? setTimeout(me.refuse, ms) : undefined;
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(me);
    });
  }

  /** The place goes to whoever has waited longest of those there is room for, not to `last` again if others wait. */
  private next(last: string | undefined): void {
    const other = this.waiting.findIndex(
      (w) => this.hasRoom(w.reach) && (!last || w.owner?.client !== last),
    );
    const i = other < 0 ? this.waiting.findIndex((w) => this.hasRoom(w.reach)) : other;
    const [first] = i < 0 ? [] : this.waiting.splice(i, 1);
    if (!first) return;
    // taken here, not when the one waiting goes on: nobody may come in between
    this.begin(first);
    first.start();
  }
}

/**
 * The turns of one plan's searches in MOTIS, also of those it starts by itself for better trips:
 * each takes a place in the line of its own and gives it back when it is done. None is held while
 * waiting for another, so plans can't lock each other out.
 */
export function turnsIn(line: Line, reach: Reach, until: number): Turn {
  return async (ask, signal) => {
    const leave = await line.enter(reach, until, signal);
    // MOTIS goes on searching when its client is gone: the place is taken until it answers
    const found = ask();
    found.then(leave, leave);
    return signal ? raceAbort(found, signal) : found;
  };
}
