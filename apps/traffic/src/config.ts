import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { REGION_CODES } from "@openwebmap/shared/region";

function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const repoRoot = resolve(import.meta.dirname, "../../..");

// Optional repo-level .env (see .env.example). Loaded here instead of `node --env-file`:
// `node --watch` crashes when the env file it is told about doesn't exist.
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** Path to Valhalla's traffic.tar. "off" disables writing live traffic into the router. */
const trafficTar = ((v) => (v === "off" ? "" : v))(
  env("TRAFFIC_TAR", resolve(repoRoot, "data/valhalla/traffic.tar")),
);

export const config = {
  port: envNumber("TRAFFIC_PORT", 8090),
  // 0.0.0.0 so the Docker gateway can reach a dev process on the host (only public data is served)
  host: env("TRAFFIC_HOST", "0.0.0.0"),
  valhallaUrl: env("VALHALLA_URL", "http://127.0.0.1:8002"),
  trafficTar,
  /**
   * Valhalla's tile extract, read to find the regular edges under each shortcut edge (the
   * shortcuts get live traffic too). Default: valhalla_tiles.tar next to traffic.tar.
   * "off" writes regular edges only.
   */
  valhallaTiles: ((v) => (v === "off" || !trafficTar ? "" : v))(
    env("VALHALLA_TILES_TAR", trafficTar && resolve(dirname(trafficTar), "valhalla_tiles.tar")),
  ),
  /** Where the map-matching cache (SQLite) and snapshots are stored. */
  stateDir: env("TRAFFIC_STATE_DIR", resolve(repoRoot, "data/traffic")),
  /** "all" (of the region's countries) and/or source ids, comma-separated (`enabled.ts`). */
  sources: env("TRAFFIC_SOURCES", "all"),
  /** Countries whose sources run: the map data's, or a list of ISO codes for a trial graph. */
  countries: env("TRAFFIC_COUNTRIES", REGION_CODES.join(",")).split(","),
  /** Parallel map-matching requests sent to Valhalla. */
  matchConcurrency: envNumber("TRAFFIC_MATCH_CONCURRENCY", 6),
  userAgent: env(
    "TRAFFIC_USER_AGENT",
    "OpenWebMap traffic collector (+https://github.com/JannikHerter/openwebmap)",
  ),
};

export type Config = typeof config;
