import { existsSync } from "node:fs";
import { resolve } from "node:path";

const env = (name: string, fallback: string) => process.env[name] || fallback;

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const repoRoot = resolve(import.meta.dirname, "../../..");
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const config = {
  dir: env("ARCHIVE_DIR", resolve(repoRoot, "data/archive")),
  trafficUrl: env("ARCHIVE_TRAFFIC_URL", "http://127.0.0.1:8090"),
  transitUrl: env("ARCHIVE_TRANSIT_URL", "http://127.0.0.1:8096"),
  /** Only /health. */
  port: envNumber("ARCHIVE_PORT", 8097),
  host: env("ARCHIVE_HOST", "127.0.0.1"),
  maxGb: envNumber("ARCHIVE_MAX_GB", 20),
  minFreeGb: envNumber("ARCHIVE_MIN_FREE_GB", 30),
  trafficIntervalS: envNumber("ARCHIVE_TRAFFIC_INTERVAL_S", 300),
  tripsIntervalS: envNumber("ARCHIVE_TRIPS_INTERVAL_S", 120),
};
