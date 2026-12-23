/**
 * What happens when in the simulated browser. The page's main thread and each of its workers have
 * a clock of their own: while one is busy, the others go on. Pure arithmetic: simulate.ts lets the
 * browser do each step and tells how long it took.
 */
import type { Link, Transfer } from "./link.ts";
import { NEVER } from "./page.ts";

/** Where the main thread's time goes: into its own work, or waiting for one of these. */
export type Waited = "workers" | "network" | "timers";

/** The page's next step at `now`; or the workers', which the page has no part in. */
export type Step = { page: false } | { page: true; messages: number[] };

interface Arrived {
  at: number;
  forWorker: boolean;
  deliver: () => void;
}

export class Schedule {
  /** the main thread's clock */
  now = 0;
  /** how long the main thread has waited, and for what */
  readonly waited: Record<Waited, number> = { workers: 0, network: 0, timers: 0 };
  private readonly link: Link;
  /** when the workers got what this step gives them */
  private given = 0;
  /** until when each worker is busy, by its thread id */
  private readonly busyUntil = new Map<string, number>();
  /** this page's workers, in the order of their start */
  private workers: string[] = [];
  /** the threads of earlier pages (and "0", for what isn't a worker) */
  private gone = new Set(["0"]);
  /** answers that are there, but whose thread hasn't got them yet */
  private arrived: Arrived[] = [];
  /** messages of the workers that the page hasn't got yet */
  private messages: Array<{ at: number; id: number }> = [];

  constructor(link: Link) {
    this.link = link;
  }

  /** Whether an answer or a message is still to come. */
  get busy() {
    return this.link.busy > 0 || this.arrived.length > 0 || this.messages.length > 0;
  }

  /** A request goes out: `after` ms into this step, or when its worker was given its work. */
  send(bytes: number, from: "worker" | { after: number }, deliver: () => void): Transfer {
    const forWorker = from === "worker";
    return this.link.send(
      bytes,
      () => this.arrived.push({ at: this.link.time, forWorker, deliver }),
      forWorker ? this.given : this.now + from.after,
    );
  }

  cancel(transfer: Transfer) {
    this.link.cancel(transfer);
  }

  /** The page gives its workers something, this many ms into the step. */
  posted(after: number) {
    this.given = Math.max(this.given, this.now + after);
  }

  /** What the step took: ms of the main thread, and of each worker by its thread id. */
  ran(main: number, workers: Record<string, number>) {
    this.now += main;
    for (const [tid, ms] of Object.entries(workers)) {
      if (!this.gone.has(tid) && !this.workers.includes(tid)) {
        this.workers.push(tid);
        this.workers.sort((a, b) => Number(a) - Number(b));
      }
      if (ms) this.busyUntil.set(tid, Math.max(this.given, this.busyUntil.get(tid) ?? 0) + ms);
    }
  }

  /** The page's n-th worker sent a message in this step: the page gets it when that one is done. */
  message(id: number, worker: number) {
    const done = this.busyUntil.get(this.workers[worker] ?? "") ?? 0;
    this.messages.push({ at: Math.max(this.given, done), id });
    this.messages.sort((a, b) => a.at - b.at || a.id - b.id);
  }

  newPage() {
    for (const tid of this.workers) this.gone.add(tid);
    this.workers = [];
    this.messages = [];
    this.arrived = [];
  }

  /**
   * Moves the time to the next step, whoever has time for theirs first, and delivers the answers
   * it begins with. `timer`: when the page's next timer or frame is due. At `limit` the page gets
   * a step without anything to do. Undefined when nothing is to come.
   */
  next(timer: number, limit: number): Step | undefined {
    const end = Math.max(limit, this.now);
    for (;;) {
      const message = this.messages[0]?.at ?? NEVER;
      const answer = this.arrived.find((a) => !a.forWorker)?.at ?? NEVER;
      const page = Math.max(this.now, Math.min(message, answer, timer));
      const workers = this.arrived.find((a) => a.forWorker)?.at ?? NEVER;
      const to = Math.min(page, workers);
      const arrival = Math.min(this.link.next(), NEVER);
      if (arrival <= Math.min(to, end)) {
        this.link.advance(arrival);
        continue;
      }
      if (to === NEVER && arrival === NEVER) return;
      if (to > end) {
        this.wait(end, "timers");
        return { page: true, messages: [] };
      }
      this.link.advance(to);
      this.given = to;
      if (workers < page) {
        // the page is busy for longer, or has nothing to do until then
        this.wait(to, "network");
        this.deliver(true, to);
        return { page: false };
      }
      this.wait(
        to,
        message <= Math.min(answer, timer) ? "workers" : answer <= timer ? "network" : "timers",
      );
      this.deliver(false, to);
      const due = this.messages.filter((m) => m.at <= to).map((m) => m.id);
      this.messages.splice(0, due.length);
      return { page: true, messages: due };
    }
  }

  /** The main thread has nothing to do until then. */
  wait(to: number, reason: Waited) {
    if (to <= this.now) return;
    this.waited[reason] += to - this.now;
    this.now = to;
  }

  private deliver(forWorker: boolean, until: number) {
    const due = this.arrived.filter((a) => a.forWorker === forWorker && a.at <= until);
    this.arrived = this.arrived.filter((a) => !due.includes(a));
    for (const answer of due) answer.deliver();
  }
}
