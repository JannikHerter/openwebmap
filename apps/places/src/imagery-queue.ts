/** Waiting for an imagery publisher: whose turn it is, and who shares a request. */

export interface PublisherQueueOptions {
  concurrency: number;
  /** At most this many of them for one service, so that one that hangs leaves some to the others. */
  perService?: number;
  ratePerSecond: number;
  burst: number;
  /** With this many waiting the next one is refused. */
  maxQueue: number;
  /** How long one may wait before it is refused. */
  maxWaitMs: number;
  now: () => number;
}

export interface Turn {
  /** True: ask the publisher now, then call `done`. False: refused, or left. */
  granted: Promise<boolean>;
  /** Gives up the place in the queue; false when it is over already (granted or refused). */
  leave: () => boolean;
}

/**
 * Turns to ask one publisher, first come, first served: at most `concurrency` at a time and
 * `ratePerSecond` on average (token bucket, bursts up to `burst`). Only a granted turn uses a
 * slot and a token: one that leaves before costs the others nothing. `T`: what is waited for.
 * A publisher can have several `service`s, which share the turns but fail each on its own.
 */
export class PublisherQueue<T> {
  private readonly opts: PublisherQueueOptions;
  /** In the order they came, so the first deadline is first too. */
  private waiting: Array<{
    item: T;
    service: string;
    deadline: number;
    answer: (granted: boolean) => void;
  }> = [];
  private tokens: number;
  private updatedAt: number;
  private active = 0;
  private readonly activeBy = new Map<string, number>();
  /** By service: its failures in a row, and until when it is paused. */
  private readonly failures = new Map<string, number>();
  private readonly pausedUntil = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PublisherQueueOptions) {
    this.opts = options;
    this.tokens = options.burst;
    this.updatedAt = options.now();
  }

  /** After 5 failures of a service in a row nobody gets a turn for it for a minute. */
  paused(service = ""): boolean {
    return this.opts.now() < (this.pausedUntil.get(service) ?? 0);
  }

  wait(item: T, service = ""): Turn {
    let leave = () => false;
    const granted = new Promise<boolean>((answer) => {
      if (this.waiting.length >= this.opts.maxQueue || this.paused(service)) {
        answer(false);
        return;
      }
      const place = { item, service, deadline: this.opts.now() + this.opts.maxWaitMs, answer };
      this.waiting.push(place);
      leave = () => {
        const at = this.waiting.indexOf(place);
        if (at < 0) return false;
        this.waiting.splice(at, 1);
        answer(false);
        return true;
      };
      this.advance();
    });
    return { granted, leave };
  }

  /**
   * Who has a turn may serve others that wait with the same request: `pick` chooses them. They
   * leave the queue without its answer, so whoever took them owes them one. `most` is how many
   * the request should serve in all: one while there are slots and tokens for everyone, which
   * is quickest; with more waiting twice its share of them, as slots don't all get free at once.
   */
  take(pick: (waiting: T[], most: number) => T[]): void {
    const requests = Math.min(this.opts.concurrency, 1 + Math.floor(this.tokens));
    const items = this.waiting.map((place) => place.item);
    const all = items.length + 1;
    const taken = new Set(pick(items, all > requests ? Math.ceil((2 * all) / requests) : 1));
    this.waiting = this.waiting.filter((place) => !taken.has(place.item));
  }

  /** Ends a granted turn; `ok` is false when the publisher's service failed. */
  done(ok: boolean, service = ""): void {
    this.active -= 1;
    this.activeBy.set(service, (this.activeBy.get(service) ?? 0) - 1);
    const failures = ok ? 0 : (this.failures.get(service) ?? 0) + 1;
    this.failures.set(service, failures % 5);
    if (failures === 5) {
      this.pausedUntil.set(service, this.opts.now() + 60_000);
      const refused = this.waiting.filter((place) => place.service === service);
      this.waiting = this.waiting.filter((place) => place.service !== service);
      for (const place of refused) place.answer(false);
    }
    this.advance();
  }

  /** Answers everyone whose turn (or deadline) has come and sets a timer for the next one. */
  private advance(): void {
    clearTimeout(this.timer);
    const { concurrency, perService = concurrency, ratePerSecond, burst } = this.opts;
    const now = this.opts.now();
    this.tokens = Math.min(burst, this.tokens + ((now - this.updatedAt) / 1000) * ratePerSecond);
    this.updatedAt = now;
    // without a slot the next `done` looks again
    let tokenMs = Infinity;
    this.waiting = this.waiting.filter(({ service, deadline, answer }) => {
      const activeBy = this.activeBy.get(service) ?? 0;
      const slot = this.active < concurrency && activeBy < perService;
      const granted = slot && this.tokens >= 1;
      if (granted) {
        this.tokens -= 1;
        this.active += 1;
        this.activeBy.set(service, activeBy + 1);
      } else if (now < deadline) {
        if (slot) tokenMs = ((1 - this.tokens) / ratePerSecond) * 1000;
        return true;
      }
      answer(granted);
      return false;
    });
    const [first] = this.waiting;
    if (!first) return;
    const waitMs = Math.ceil(Math.min(tokenMs, first.deadline - now));
    this.timer = setTimeout(() => this.advance(), waitMs);
  }
}

export interface Work<T> {
  result: Promise<T>;
  /** Called when nobody waits for the result any more: true when the work ends with that. */
  leave: () => boolean;
}

/** Work that everyone who asks for the same key shares, until the last of them has left. */
export class SharedWork<T> {
  private readonly running = new Map<string, Work<T> & { callers: number }>();

  /** The result for `key`, from `start` unless it is on its way; undefined once `signal` aborts. */
  async join(
    key: string,
    signal: AbortSignal | undefined,
    start: () => Work<T>,
  ): Promise<T | undefined> {
    if (signal?.aborted) return undefined;
    const work = this.running.get(key) ?? this.begin(key, start());
    work.callers += 1;
    return new Promise((resolve, reject) => {
      const left = () => {
        resolve(undefined);
        work.callers -= 1;
        // at once: whoever asks next starts anew instead of sharing what ended
        if (work.callers === 0 && work.leave()) this.end(key, work);
      };
      signal?.addEventListener("abort", left, { once: true });
      work.result.then(resolve, reject).finally(() => signal?.removeEventListener("abort", left));
    });
  }

  private begin(key: string, started: Work<T>) {
    const work = { ...started, callers: 0 };
    this.running.set(key, work);
    const over = () => this.end(key, work);
    work.result.then(over, over);
    return work;
  }

  private end(key: string, work: Work<T>): void {
    if (this.running.get(key) === work) this.running.delete(key);
  }
}
