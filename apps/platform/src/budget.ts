import { RateLimiter } from "@openwebmap/shared/limits";
import type { Offer } from "./offers.ts";

/**
 * What one answer costs, in points. Roughly the work it makes for the server: a search is a
 * fraction of what a route is, and a transit plan asks the router for dozens of trees.
 */
export const COST: Record<Offer, number> = { search: 1, route: 5, transit: 25 };

export interface SiteRule {
  /** Points a day instead of the free amount. 0 blocks the site. */
  perDay: number;
}

export interface BudgetOptions {
  /** Points a site may use in a day (UTC) without asking anyone. */
  sitePerDay: number;
  /** Points all sites together may use in a day: our own apps' visitors come first. */
  allPerDay: number;
  /** Points one visitor may use at once, and gets back per second. */
  visitorBurst: number;
  visitorPerSecond: number;
  /** Points one visitor may use in a day: less than a site has, or one address could use up a site's. */
  visitorPerDay: number;
  /** Sites with a rule of their own, by host name. */
  sites?: Map<string, SiteRule>;
  now?: () => number;
}

export type Refusal = "visitor" | "site" | "all" | "blocked";
export interface Verdict {
  refused?: Refusal;
  /** What the site has left today, and its amount. */
  left: number;
  limit: number;
  /** Seconds until asking again makes sense. */
  retryAfter: number;
  /** The question came to nothing because we had no time for it: it costs nothing. */
  giveBack?: () => void;
}

const DAY_MS = 86_400_000;
/** Sites remembered at once: made-up Origin headers must not fill the memory. */
const MAX_SITES = 20_000;
/** Every name that no longer fits shares one budget. */
const OTHERS = "(others)";

/**
 * A home's or a rented server's network: a provider often gives out a whole /56, 256 of the /64
 * `clientKey` counts. The amount for a day is one for all of them.
 */
export function networkOf(client: string): string {
  const groups = /^([^:/]+:[^:/]+:[^:/]+):([^:/]+)::\/64$/.exec(client);
  if (!groups) return client;
  return `${groups[1]}:${(groups[2] ?? "").padStart(4, "0").slice(0, 2)}00::/56`;
}

/**
 * Counts what sites and visitors use. In memory only: a site's name with its points of today,
 * and visitors as RateLimiter keeps them (salted hashes, until their buckets are full again: the
 * day's fills within a minute after a single search, and takes a day after all of it was used).
 * Which visitor used which site is never put together.
 */
export class Budget {
  private readonly options: BudgetOptions;
  private readonly now: () => number;
  private readonly visitors: RateLimiter;
  private readonly visitorDays: RateLimiter;
  private day = 0;
  private used = new Map<string, number>();
  private total = 0;

  constructor(options: BudgetOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.visitors = new RateLimiter(options.visitorBurst, options.visitorPerSecond);
    this.visitorDays = new RateLimiter(options.visitorPerDay, options.visitorPerDay / 86_400);
  }

  take(site: string, visitor: string, points: number): Verdict {
    const now = this.now();
    const today = Math.floor(now / DAY_MS);
    if (today !== this.day) {
      this.day = today;
      this.used = new Map();
      this.total = 0;
    }
    const limit = this.options.sites?.get(site)?.perDay ?? this.options.sitePerDay;
    const key = this.used.has(site) || this.used.size < MAX_SITES ? site : OTHERS;
    const used = this.used.get(key) ?? 0;
    const tomorrow = Math.ceil(((today + 1) * DAY_MS - now) / 1000);
    const left = Math.max(0, limit - used);
    if (limit === 0) return { refused: "blocked", left: 0, limit, retryAfter: DAY_MS / 1000 };
    if (used + points > limit) return { refused: "site", left, limit, retryAfter: tomorrow };
    if (this.total + points > this.options.allPerDay)
      return { refused: "all", left, limit, retryAfter: tomorrow };
    // the visitor last: a refusal above must not cost them anything
    const { visitorBurst, visitorPerSecond, visitorPerDay } = this.options;
    const refused = (perSecond: number): Verdict => ({
      refused: "visitor",
      left,
      limit,
      retryAfter: Math.ceil(points / perSecond),
    });
    const atOnce = Math.min(points, visitorBurst);
    if (!this.visitors.take(visitor, now, atOnce)) return refused(visitorPerSecond);
    const network = networkOf(visitor);
    if (!this.visitorDays.take(network, now, points)) {
      this.visitors.give(visitor, atOnce);
      return refused(visitorPerDay / 86_400);
    }
    this.used.set(key, used + points);
    this.total += points;
    const giveBack = () => {
      this.visitors.give(visitor, atOnce);
      this.visitorDays.give(network, points);
      if (this.day !== today) return;
      this.used.set(key, (this.used.get(key) ?? points) - points);
      this.total -= points;
    };
    return { left: left - points, limit, retryAfter: 0, giveBack };
  }

  /** For the operator: today's sites, the biggest first. */
  report(top = 50) {
    return {
      total: this.total,
      limit: this.options.allPerDay,
      sites: [...this.used]
        .sort((a, b) => b[1] - a[1])
        .slice(0, top)
        .map(([site, points]) => ({ site, points })),
    };
  }
}
