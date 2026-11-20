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
  /** Path prefix under which the gateway exposes this service (for proxy URLs). */
  publicPrefix: env("PLACES_PUBLIC_PREFIX", "/api/places"),
  /** OSM API for "report a problem" notes (the dev API for testing: master.apis.dev.openstreetmap.org). */
  osmApi: env("PLACES_OSM_API", "https://api.openstreetmap.org"),
  // Wikimedia asks for a descriptive User-Agent with a way to contact the operator
  userAgent: env(
    "PLACES_USER_AGENT",
    "OpenWebMap/0.1 (+https://github.com/JannikHerter/openwebmap)",
  ),
};
