import { createHash, randomBytes } from "node:crypto";

/**
 * Per-client token bucket: `burst` requests at once, then `perSecond`. Clients are kept as
 * short salted hashes, never as addresses, and forgotten once their bucket is full again.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly salt = randomBytes(16).toString("hex");
  private readonly burst: number;
  private readonly perSecond: number;

  constructor(burst: number, perSecond: number) {
    this.burst = burst;
    this.perSecond = perSecond;
  }

  take(client: string, now = Date.now()): boolean {
    const key = createHash("sha256").update(`${this.salt}:${client}`).digest("hex").slice(0, 16);
    const b = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    const tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSecond);
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: now });
      return false;
    }
    this.buckets.set(key, { tokens: tokens - 1, at: now });
    if (this.buckets.size > 10_000) this.sweep(now);
    return true;
  }

  private sweep(now: number) {
    const full = this.burst / this.perSecond;
    for (const [key, b] of this.buckets) if ((now - b.at) / 1000 >= full) this.buckets.delete(key);
  }
}

/**
 * Defaults: place cards call media, reviews and street photos once each (a person opening a
 * card a second is far below this); map tiles come in bursts of a few hundred per view.
 */
export function defaultLimits() {
  return { lookups: new RateLimiter(60, 1), tiles: new RateLimiter(1200, 20) };
}
