import { parseOffers } from "./offers.ts";

const { env } = process;
const number = (name: string, fallback: number) => {
  const value = Number(env[name] || fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number`);
  return value;
};

/** The address other sites use, as compose.platform.yml gives it to the gateway. */
export function siteUrl(name: string | undefined): string {
  if (!name) return "";
  return /^https?:\/\//.test(name) ? name.replace(/\/$/, "") : `https://${name}`;
}

export const config = {
  port: number("PORT", 8098),
  upstreams: {
    geocoder: env.GEOCODER_URL || "http://localhost:2322",
    valhalla: env.VALHALLA_URL || "http://localhost:8002",
  },
  limits: env.LIMITS_URL || "http://localhost:2324",
  site: siteUrl(env.OWM_PLATFORM_SITE),
  /** Host names, their subdomains too, that get nothing. */
  blocked: (env.OWM_PLATFORM_BLOCKED ?? "")
    .toLowerCase()
    .split(/[,\s]+/)
    .filter(Boolean),
  /** Empty: nothing is offered. */
  offers: parseOffers(env.OWM_PLATFORM_OFFERS),
  /**
   * Live traffic in other sites' routes: off. It is made from closures we may show in our own
   * apps, but may not hand on in every case (the law note's question 7).
   */
  live: env.OWM_PLATFORM_LIVE_TRAFFIC === "1",
  /** The layer is a switch of its own: it can go without the interfaces. */
  compatDir: env.OWM_PLATFORM_COMPAT === "1" ? env.COMPAT_DIR || "packages/compat/dist" : undefined,
  /** Where the layer's files of earlier versions stay for a while (server.ts). */
  keptDir: env.COMPAT_KEPT_DIR || undefined,
  /** Megabytes sent. A first view of a map is about one; 500 GB are half of what the box may send in a day. */
  traffic: {
    sitePerDay: 1000 * number("OWM_PLATFORM_SITE_GB", 20),
    allPerDay: 1000 * number("OWM_PLATFORM_ALL_GB", 500),
    // an office behind one address opens many
    visitorBurst: 200,
    visitorPerSecond: 1,
    visitorPerDay: 3_000,
  },
  budget: {
    // 5,000 searches, or 1,000 routes in a town: a shop's or a club's page never gets there
    sitePerDay: number("OWM_PLATFORM_SITE_POINTS", 5_000),
    allPerDay: number("OWM_PLATFORM_ALL_POINTS", 500_000),
    // a search as somebody types, a few routes one after the other
    visitorBurst: number("OWM_PLATFORM_VISITOR_BURST", 100),
    visitorPerSecond: number("OWM_PLATFORM_VISITOR_PER_SECOND", 2),
    // an address can say it comes from any site: alone it mustn't use up what that site has
    visitorPerDay: number("OWM_PLATFORM_VISITOR_PER_DAY", 2_000),
  },
};
