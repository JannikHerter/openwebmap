/**
 * A network connection that exists only as arithmetic: when would these answers have arrived?
 * Every request waits a round trip, then the answers under way share the bandwidth equally, as
 * HTTP/2 streams do. Times are the simulation's ms, so nothing here waits.
 */
export interface Transfer {
  /** when its first byte can arrive */
  from: number;
  /** bytes still to come */
  left: number;
  deliver: () => void;
}

export class Link {
  private readonly transfers = new Set<Transfer>();
  private now = 0;
  private readonly rtt: number;
  /** bytes per ms */
  private readonly rate: number;

  constructor(rtt: number, bytesPerSecond: number) {
    this.rtt = rtt;
    this.rate = bytesPerSecond / 1000;
  }

  get time() {
    return this.now;
  }

  get busy() {
    return this.transfers.size;
  }

  /** `at`: when the request goes out. */
  send(bytes: number, deliver: () => void, at = this.now): Transfer {
    const transfer = { from: Math.max(at, this.now) + this.rtt, left: bytes, deliver };
    this.transfers.add(transfer);
    return transfer;
  }

  cancel(transfer: Transfer) {
    this.transfers.delete(transfer);
  }

  /** When the next answer is complete if no other request comes, Infinity without any. */
  next(): number {
    const left = new Map([...this.transfers].map((t) => [t, t.left]));
    let now = this.now;
    while (left.size) {
      const { flowing, until, done } = this.phase(now, left);
      if (done) return until;
      for (const t of flowing)
        left.set(t, (left.get(t) as number) - this.share(flowing, now, until));
      now = until;
    }
    return Number.POSITIVE_INFINITY;
  }

  /** Moves the time on and delivers what is complete by then, in order. */
  advance(to: number) {
    while (this.transfers.size) {
      const left = new Map([...this.transfers].map((t) => [t, t.left]));
      const { flowing, until, done } = this.phase(this.now, left);
      const end = Math.min(until, to);
      if (end > this.now) {
        const share = this.share(flowing, this.now, end);
        for (const t of flowing) t.left -= share;
        this.now = end;
      }
      if (until > to) break;
      if (!done) continue;
      for (const t of flowing)
        if (t.left <= 0.01) {
          this.transfers.delete(t);
          t.deliver();
        }
    }
    this.now = Math.max(this.now, to);
  }

  private share(flowing: Transfer[], from: number, to: number) {
    return ((to - from) * this.rate) / Math.max(1, flowing.length);
  }

  /** Until when the same answers flow: one of them is complete, or another one begins. */
  private phase(now: number, left: Map<Transfer, number>) {
    const flowing = [...left.keys()].filter((t) => t.from <= now);
    const least = Math.min(...flowing.map((t) => left.get(t) as number));
    const complete = flowing.length
      ? now + (Math.max(0, least) * flowing.length) / this.rate
      : Number.POSITIVE_INFINITY;
    const begins = Math.min(...[...left.keys()].filter((t) => t.from > now).map((t) => t.from));
    return { flowing, until: Math.min(complete, begins), done: complete <= begins };
  }
}
