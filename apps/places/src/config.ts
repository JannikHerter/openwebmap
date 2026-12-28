import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../../..");
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name: string, fallback: string) => {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
};

const cacheDir = env("PLACES_CACHE_DIR", resolve(repoRoot, "data/places-cache"));
mkdirSync(cacheDir, { recursive: true });

/** Secret for signing proxy URLs; generated once and kept with the cache. */
function loadSecret(): string {
  const fromEnv = process.env.PLACES_SECRET;
  if (fromEnv) return fromEnv;
  const file = resolve(cacheDir, ".secret");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const secret = randomBytes(32).toString("hex");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export const config = {
  port: Number(env("PLACES_PORT", "8091")),
  host: env("PLACES_HOST", "0.0.0.0"),
  cacheDir,
  /** Max size of the on-disk image cache. */
  cacheMaxBytes: Number(env("PLACES_CACHE_MAX_MB", "2048")) * 1024 * 1024,
  secret: loadSecret(),
  imagery: {
    /** Max size of the on-disk aerial imagery tile cache. */
    cacheMaxBytes: Number(env("IMAGERY_CACHE_MAX_MB", "4096")) * 1024 * 1024,
    /** Orthophotos are flown every 1–3 years; refetch a tile after this many days. */
    ttlMs: Number(env("IMAGERY_TTL_DAYS", "30")) * 86_400_000,
    /** Per publisher: parallel requests and average requests per second. */
    concurrency: Number(env("IMAGERY_UPSTREAM_CONCURRENCY", "6")),
    ratePerSecond: Number(env("IMAGERY_UPSTREAM_RPS", "10")),
    /** Sources that are off by default (see imagery.ts `disabled`), e.g. "sk-2025". */
    enable: env("IMAGERY_ENABLE", "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  },
  /**
   * New live-location shares per client and hour. Locally every browser is one client (the
   * Docker bridge), so a test run needs more.
   */
  liveSharesPerHour: Number(env("LIVE_SHARES_PER_HOUR", "10")),
  /**
   * The Android app's offline region files (data/tiles/offline): those that are recipes are
   * assembled here (offline-files.ts, ADR 0018).
   */
  offlineDir: env("PLACES_OFFLINE_DIR", resolve(repoRoot, "data/tiles/offline")),
  /** Path prefix under which the gateway exposes this service (for proxy URLs). */
  publicPrefix: env("PLACES_PUBLIC_PREFIX", "/api/places"),
  /** GitHub repository (owner/name) whose `android-v*` releases the web app offers. */
  androidRepo: env("PLACES_ANDROID_REPO", "JannikHerter/openwebmap"),
  /** Which countries the server has, and their box (scripts/data/regions.sh `region_json`). */
  regionFile: env("PLACES_REGION_FILE", resolve(repoRoot, "data/tiles/region.json")),
  /**
   * The terrain archive (Mapterhorn, the map's hillshade), for the ground height of a place:
   * its weather forecast comes from a station at about the same height (ADR 0017).
   */
  terrainFile: env("PLACES_TERRAIN_FILE", resolve(repoRoot, "data/tiles/terrain.pmtiles")),
  /**
   * Valhalla's `/height`, asked where the terrain archive has no height (no file, or outside
   * it): useful only with elevation tiles mounted. Without any height the nearest station is used.
   */
  valhallaUrl: env("PLACES_VALHALLA_URL", "http://localhost:8002"),
  /**
   * Shared place links' previews in messengers (src/preview): the basemap they draw from, the
   * map's label font, our geocoder for the address, and the site's address for the absolute
   * URLs (empty: what the gateway was asked for).
   */
  preview: {
    basemap: env("PLACES_BASEMAP_FILE", resolve(repoRoot, "data/tiles/basemap.pmtiles")),
    fontDir: env("PLACES_FONT_DIR", resolve(repoRoot, "data/assets/fonts/Noto Sans Medium")),
    geocoderUrl: env("PLACES_GEOCODER_URL", "http://localhost:2322"),
    publicOrigin: env("PLACES_PUBLIC_ORIGIN", ""),
  },
  /**
   * OSM API for "report a problem" notes. The dev API unless set: a note from a dev server or
   * the local stack is never a real, public one. Deployments set the live API
   * (https://api.openstreetmap.org, infra/compose.images.yml; ADR 0006).
   */
  osmApi: env("PLACES_OSM_API", "https://master.apis.dev.openstreetmap.org"),
  // Wikimedia asks for a descriptive User-Agent with a way to contact the operator
  userAgent: env(
    "PLACES_USER_AGENT",
    "OpenWebMap/0.1 (+https://github.com/JannikHerter/openwebmap)",
  ),
};
