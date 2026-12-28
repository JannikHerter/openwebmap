import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { MAX_FAR_SEARCHES, MAX_SEARCHES } from "./line.ts";

const repoRoot = resolve(import.meta.dirname, "../../..");
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name: string, fallback: string) => {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
};

/** `value` if it is a number ≥ `min`, else `fallback` (a typo mustn't switch a limit off). */
function atLeast(value: number, min: number, fallback: number): number {
  return Number.isFinite(value) && value >= min ? value : fallback;
}

export const config = {
  port: Number(env("TRANSIT_PORT", "8096")),
  host: env("TRANSIT_HOST", "0.0.0.0"),
  /** MOTIS (without its own street graph: street_routing: false). */
  motisUrl: env("TRANSIT_MOTIS_URL", "http://localhost:8095"),
  /** Only when MOTIS and this service share its timetable file (compose). */
  hikeTimetable: env("TRANSIT_HIKE_TIMETABLE", ""),
  /**
   * MOTIS' searches for plans at once, and those for far trips among them: more wait in line.
   * The reason for the numbers is in line.ts.
   */
  motisSearches: atLeast(Number(env("TRANSIT_MOTIS_SEARCHES", "")) || 0, 1, MAX_SEARCHES),
  motisFarSearches: atLeast(
    Number(env("TRANSIT_MOTIS_FAR_SEARCHES", "")) || 0,
    1,
    MAX_FAR_SEARCHES,
  ),
  valhallaUrl: env("TRANSIT_VALHALLA_URL", "http://localhost:8002"),
  /** Parallel requests to Valhalla (it runs VALHALLA_THREADS workers). */
  valhallaConcurrency: Number(env("TRANSIT_VALHALLA_CONCURRENCY", "6")),
  /** osr's (MOTIS' street router) speeds, so times stay what MOTIS showed before. */
  walkSpeed: Number(env("TRANSIT_WALK_SPEED", "1.2")),
  bikeSpeed: Number(env("TRANSIT_BIKE_SPEED", "4.2")),
  /** Valhalla's cycling_speed giving osr's ride times (see valhalla.ts). */
  bikeValhallaKmh: Number(env("TRANSIT_BIKE_VALHALLA_KMH", "18")),
  /** MOTIS' limits (street_routing_max_prepost_transit_seconds, _max_direct_seconds). */
  maxPrePostS: Number(env("TRANSIT_MAX_PREPOST_S", "1800")),
  maxDirectS: Number(env("TRANSIT_MAX_DIRECT_S", "7200")),
  /** GBFS feed list written by scripts/data/import-transit.sh; empty = no sharing. */
  gbfsFeeds: env("TRANSIT_GBFS_FEEDS_FILE", resolve(repoRoot, "data/transit/live/gbfs-feeds.json")),
  /**
   * Headers that a publisher of shared vehicles wants with every request (`header` in
   * scripts/data/sharing-feeds.jsonl). Without a value its systems are off and it isn't asked.
   * Entur (Norway) wants "<company>-<application>",
   * sharedmobility.ch (Switzerland) a mail address. Each value goes only to its `origin`.
   */
  gbfsHeaders: {
    "Client-Identifier": {
      origin: "https://gbfs.urbansharing.com",
      value: "openwebmap-transit",
    },
    "ET-Client-Name": {
      origin: "https://api.entur.io",
      value: env("TRANSIT_ENTUR_CLIENT_NAME", ""),
    },
    Authorization: {
      origin: "https://sharedmobility.ch",
      value: env("TRANSIT_SHAREDMOBILITY_CONTACT", ""),
    },
  },
  stationExits: env(
    "TRANSIT_STATION_EXITS_FILE",
    resolve(repoRoot, "data/transit/live/station-exits.json"),
  ),
  occupancy: env("TRANSIT_OCCUPANCY_FILE", resolve(repoRoot, "data/transit/live/occupancy.sqlite")),
  /** The import's timetables and their publishers (credits.ts), written by import-transit.sh. */
  credits: env("TRANSIT_CREDITS_FILE", resolve(repoRoot, "data/transit/live/feeds.json")),
  /** The timetable files this server fetched and passes on (timetables.ts). */
  served: env("TRANSIT_SERVED_DIR", resolve(repoRoot, "data/transit/served/public")),
  /** Our times to change of some feeds, written by import-transit.sh (timetables.ts too). */
  transferTimes: env(
    "TRANSIT_TRANSFER_TIMES_DIR",
    resolve(repoRoot, "data/transit/live/transfer-times"),
  ),
  /** Park-and-ride and hiking car parks written by scripts/data/build-overlays.sh. */
  carParks: env("TRANSIT_CARPARKS_FILE", resolve(repoRoot, "data/tiles/carparks.json")),
  /** The outlines of airports and terminals, among other venues', by scripts/data/build-venues.sh. */
  venues: env("TRANSIT_VENUES_FILE", resolve(repoRoot, "data/geocoder/venues.geojsonl")),
  /** The waymarked hiking routes written by scripts/data/build-overlays.sh (hikes.ts). */
  hikingRoutes: env(
    "TRANSIT_HIKING_ROUTES_FILE",
    resolve(repoRoot, "data/tiles/hiking-routes.json"),
  ),
  /**
   * The terrain archive (Mapterhorn, the map's hillshade): the heights along a hiking Stage,
   * for its climb and DIN time (heights.ts, ADR 0017). Valhalla's `/height` where it has none.
   */
  terrainFile: env("TRANSIT_TERRAIN_FILE", resolve(repoRoot, "data/tiles/terrain.pmtiles")),
  /**
   * Realtime (GTFS-RT) feeds MOTIS fetches from here (realtime.ts): the list
   * scripts/data/import-transit.sh writes (data/transit/live/gtfsrt-feeds.json), set by
   * compose for the container only. Empty (the default) = no relay: a second transit service
   * (pnpm dev:transit, a comparison run next to the container) mustn't ask the publishers too.
   */
  rtFeeds: env("TRANSIT_RT_FEEDS_FILE", ""),
  /**
   * Folder for the relay's copies of those feeds, for one service alone: in a volume they
   * outlive the container, so MOTIS has live data right after an update. Empty: in /tmp.
   */
  rtDir: env("TRANSIT_RT_DIR", ""),
  /**
   * Seconds between two requests to one realtime publisher (more after errors), at most: one
   * with many feeds is asked more often, one in transit-hosts.json as said there; ≥ 5.
   */
  rtHostGapS: atLeast(Number(env("TRANSIT_RT_HOST_GAP_S", "30")), 5, 30),
  /**
   * Per client: plans at once and per second, plans with shared vehicles at once and per
   * second (server.ts defaultLimits, which says why not more). Locally every browser and benchmark is one client.
   */
  limits: {
    planBurst: Number(env("TRANSIT_PLAN_BURST", "30")),
    planRate: Number(env("TRANSIT_PLAN_RATE", "0.5")),
    sharingBurst: Number(env("TRANSIT_SHARING_BURST", "10")),
    sharingRate: Number(env("TRANSIT_SHARING_RATE", "0.2")),
  },
  userAgent: env("TRANSIT_USER_AGENT", "OpenWebMap-transit"),
};
