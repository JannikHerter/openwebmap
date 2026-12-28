import { createHash, type Hash } from "node:crypto";
import { Random } from "./random.ts";

/** What an event belongs to: when that is dead, the event doesn't happen. */
export interface Owner {
  readonly name: string;
  readonly alive: boolean;
  /** The time zone its computer is set to; UTC if nothing is said. */
  readonly zone?: string;
  /** An error nobody caught while the owner's code ran. */
  failed(error: unknown): void;
}

export interface Scheduled {
  readonly time: number;
  cancelled: boolean;
}

interface Entry extends Scheduled {
  seq: number;
  owner: Owner;
  label: string;
  run: () => unknown;
}

/**
 * `Date` and `Intl` take the time zone from the real process, in every realm of it. So it is set to
 * that of whoever runs: neither the zone of the computer that runs the bottle nor a neighbour's
 * may show.
 */
function setZone(zone: string): void {
  if (process.env.TZ !== zone) process.env.TZ = zone;
}

/** The real one: code inside the bottle gets others (process.ts). */
const realImmediate = setImmediate;

/**
 * The world's one clock and its list of what happens next. Nothing in the bottle waits for real
 * time: `run` takes the earliest event, sets the clock to it, lets it happen, waits until
 * everything it started in memory is done (promises, streams), and takes the next. So one thing
 * happens at a time, in an order that depends on the seed alone.
 *
 * Whatever happened goes into a running hash (`fingerprint`): two runs with the same seed must
 * have the same one, else something real got in (a clock, a thread, a file's inode).
 */
export class Kernel {
  /** Milliseconds since 1970, in the bottle. */
  now: number;
  readonly start: number;
  readonly random: Random;
  events = 0;
  /** Whose code runs at the moment. */
  current: Owner | undefined;
  /** Work in real time (loading a program) that must be done before the next event. */
  readonly between: Array<() => Promise<void>> = [];
  /** Answers that come from a real thread (Web Crypto): the event isn't over before them. */
  private readonly awaited = new Set<Promise<unknown>>();
  private readonly heap: Entry[] = [];
  private seq = 0;
  private readonly hash: Hash = createHash("sha256");
  /** Keep what happened as text too, to compare two runs (`Kernel.trace`). */
  readonly trace: string[] | undefined;

  constructor(options: { seed: number | string; start: number; trace?: boolean }) {
    this.now = options.start;
    this.start = options.start;
    this.random = new Random(options.seed);
    this.trace = options.trace ? [] : undefined;
  }

  /** Something the run is recognised by: goes into the fingerprint. */
  note(text: string): void {
    const line = `${(this.now - this.start).toFixed(3)} ${text}`;
    this.hash.update(line).update("\n");
    this.trace?.push(line);
  }

  fingerprint(): string {
    return this.hash.copy().digest("hex").slice(0, 16);
  }

  after(ms: number, owner: Owner, label: string, run: () => unknown): Scheduled {
    return this.at(this.now + Math.max(0, ms), owner, label, run);
  }

  at(time: number, owner: Owner, label: string, run: () => unknown): Scheduled {
    const entry: Entry = {
      time: Math.max(this.now, time),
      seq: this.seq++,
      owner,
      label,
      run,
      cancelled: false,
    };
    this.push(entry);
    return entry;
  }

  /** Lets the world go on until this time (inclusive). */
  async run(until: number): Promise<void> {
    const { TZ } = process.env;
    try {
      for (;;) {
        const next = this.heap[0];
        if (!next || next.time > until) break;
        this.pop();
        if (next.cancelled || !next.owner.alive) continue;
        this.now = next.time;
        await this.happen(next.owner, next.label, next.run);
      }
    } finally {
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    }
    this.now = Math.max(this.now, until);
  }

  /** Makes the world wait for something that really takes time outside it. */
  hold<T>(work: Promise<T>): Promise<T> {
    this.awaited.add(work);
    const over = () => this.awaited.delete(work);
    work.then(over, over);
    return work;
  }

  /** Runs code of an owner now, and all that follows from it in memory. */
  async happen(owner: Owner, label: string, run: () => unknown): Promise<void> {
    this.events++;
    this.note(`${owner.name} ${label}`);
    this.current = owner;
    setZone(owner.zone ?? "UTC");
    try {
      run();
    } catch (error) {
      owner.failed(error);
    }
    // After the promises and `process.nextTick`s: nothing in here uses a thread or a socket.
    await new Promise<void>((done) => realImmediate(done));
    while (this.awaited.size) {
      await Promise.allSettled(this.awaited);
      await new Promise<void>((done) => realImmediate(done));
    }
    this.current = undefined;
    for (let work = this.between.shift(); work; work = this.between.shift()) await work();
  }

  // --- a binary heap by time, then by the order of scheduling ---

  private before(a: Entry, b: Entry): boolean {
    return a.time < b.time || (a.time === b.time && a.seq < b.seq);
  }

  private push(entry: Entry): void {
    const heap = this.heap;
    let i = heap.push(entry) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.before(entry, heap[parent] as Entry)) break;
      heap[i] = heap[parent] as Entry;
      i = parent;
    }
    heap[i] = entry;
  }

  private pop(): void {
    const heap = this.heap;
    const last = heap.pop() as Entry;
    if (!heap.length) return;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && this.before(heap[child + 1] as Entry, heap[child] as Entry))
        child++;
      if (!this.before(heap[child] as Entry, last)) break;
      heap[i] = heap[child] as Entry;
      i = child;
    }
    heap[i] = last;
  }
}
