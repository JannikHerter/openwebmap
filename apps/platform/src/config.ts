import { readFileSync } from "node:fs";
import type { SiteRule } from "./budget.ts";
import { parseOffers } from "./offers.ts";

const { env } = process;
const number = (name: string, fallback: number) => {
  const value = Number(env[name] || fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number`);
  return value;
};

/**
 * Sites with amounts of their own: points and maps a day, 0 blocks.
 * `{"example.org": {"points": 100000, "maps": 200000}, "spam.example": {"points": 0, "maps": 0}}`
 */
export function parseSites(json: string): Record<"points" | "maps", Map<string, SiteRule>> {
  const sites = { points: new Map<string, SiteRule>(), maps: new Map<string, SiteRule>() };
  for (const [name, rule] of Object.entries(JSON.parse(json) as Record<string, object>)) {
    const site = name.toLowerCase().replace(/^www\./, "");
    for (const [kind, perDay] of Object.entries(rule ?? {})) {
      if ((kind !== "points" && kind !== "maps") || !Number.isFinite(perDay))
        throw new Error(`sites: ${name} may have "points" and "maps", as numbers`);
      sites[kind].set(site, { perDay });
    }
  }
  return sites;
}

const sites = env.OWM_PLATFORM_SITES
  ? parseSites(readFileSync(env.OWM_PLATFORM_SITES, "utf8"))
  : undefined;

export const config = {
  port: number("PORT", 8097),
  upstreams: {
    geocoder: env.GEOCODER_URL || "http://localhost:2322",
    valhalla: env.VALHALLA_URL || "http://localhost:8002",
    transit: env.TRANSIT_URL || "http://localhost:8096",
  },
  /** Empty: nothing is offered. */
  offers: parseOffers(env.OWM_PLATFORM_OFFERS),
  /**
   * Live traffic in other sites' routes: off. It is made from closures we may show in our own
   * apps, but may not hand on in every case (the law note's question 7).
   */
  live: env.OWM_PLATFORM_LIVE_TRAFFIC === "1",
  /** The layer is a switch of its own: it can go without the interfaces. */
  compatDir: env.OWM_PLATFORM_COMPAT === "1" ? env.COMPAT_DIR || "packages/compat/dist" : undefined,
  /** 20,000 first views are about 20 GB; 500,000 about 500 GB, half of what the box may send in a day. */
  maps: {
    sitePerDay: number("OWM_PLATFORM_SITE_MAPS", 20_000),
    allPerDay: number("OWM_PLATFORM_ALL_MAPS", 500_000),
    // an office behind one address opens many
    visitorBurst: 100,
    visitorPerSecond: 1,
    visitorPerDay: 2_000,
    ...(sites ? { sites: sites.maps } : {}),
  },
  budget: {
    // 5,000 searches, or 1,000 routes: a shop's or a club's page never gets there
    sitePerDay: number("OWM_PLATFORM_SITE_POINTS", 5_000),
    allPerDay: number("OWM_PLATFORM_ALL_POINTS", 500_000),
    // a search as somebody types, a few routes one after the other
    visitorBurst: number("OWM_PLATFORM_VISITOR_BURST", 60),
    visitorPerSecond: number("OWM_PLATFORM_VISITOR_PER_SECOND", 2),
    // an address can say it comes from any site: alone it mustn't use up what that site has
    visitorPerDay: number("OWM_PLATFORM_VISITOR_PER_DAY", 2_000),
    ...(sites ? { sites: sites.points } : {}),
  },
};
