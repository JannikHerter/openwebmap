/**
 * A small in-memory cache with a time to live and a size cap (oldest entries go first).
 * Expired entries leave the memory by themselves: some keys are where somebody starts.
 */
export class TtlCache<V> {
  private readonly map = new Map<string, { v: V; until: number }>();
  private readonly max: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  /** Runs when the oldest entry expires; none while the cache is empty. */
  private timer: NodeJS.Timeout | undefined;

  constructor(max: number, ttlMs: number, now: () => number = Date.now) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.until < this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return e.v;
  }

  set(key: string, v: V): void {
    this.map.delete(key);
    this.map.set(key, { v, until: this.now() + this.ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    this.sweepLater();
  }

  /** Every entry lives equally long and `get` doesn't move them: the first one expires first. */
  private sweepLater(): void {
    const oldest = this.map.values().next().value;
    if (this.timer || !oldest) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        const now = this.now();
        for (const [key, e] of this.map) {
          if (e.until >= now) break;
          this.map.delete(key);
        }
        this.sweepLater();
      },
      oldest.until - this.now() + 1,
    );
    this.timer.unref();
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }
}
