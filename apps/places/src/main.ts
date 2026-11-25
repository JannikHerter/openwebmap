import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { AirQualityStore } from "./air/uba.ts";
import { ChargingStore } from "./charging/store.ts";
import { config } from "./config.ts";
import { type Coverage, IMAGERY_SOURCES, resolveSources } from "./imagery.ts";
import { TileCache } from "./imagery-cache.ts";
import { LiveShares } from "./live.ts";
import { NoteLimiter } from "./notes.ts";
import { ImageCache } from "./proxy.ts";
import { RadarService } from "./radar.ts";
import { createApp } from "./server.ts";
import { WarningStore } from "./weather/dwd.ts";

const images = new ImageCache(config.cacheDir, config.cacheMaxBytes, config.userAgent);
void images.prune().catch(() => {});
// live EV charging availability; PLACES_CHARGING=0 disables polling the feeds
const charging = new ChargingStore(config.userAgent, fetch, config.cacheDir);
if (process.env.PLACES_CHARGING !== "0") charging.start();
// official weather warnings (DE: DWD); PLACES_WARNINGS=0 disables polling
const warnings = new WarningStore(config.userAgent);
if (process.env.PLACES_WARNINGS !== "0") warnings.start();
// air quality (DE: Umweltbundesamt), hourly; PLACES_AIR=0 disables polling
const air = new AirQualityStore(config.userAgent);
if (process.env.PLACES_AIR !== "0")
  air.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
const coverage = JSON.parse(
  readFileSync(join(import.meta.dirname, "imagery-coverage.json"), "utf8"),
) as Coverage;
const tiles = new TileCache({
  dir: join(config.cacheDir, "imagery"),
  maxBytes: config.imagery.cacheMaxBytes,
  ttlMs: config.imagery.ttlMs,
  userAgent: config.userAgent,
  concurrency: config.imagery.concurrency,
  ratePerSecond: config.imagery.ratePerSecond,
});
void tiles.prune();
const app = createApp({
  charging,
  warnings,
  air,
  // at most 10 new shares per client and hour
  live: { shares: new LiveShares(), limiter: new NoteLimiter(config.liveSharesPerHour, 20_000) },
  notes: { limiter: new NoteLimiter(), osmApi: config.osmApi },
  radar: new RadarService(config.userAgent),
  userAgent: config.userAgent,
  secret: config.secret,
  publicPrefix: config.publicPrefix,
  images,
  imagery: { sources: resolveSources(IMAGERY_SOURCES, coverage, config.imagery.enable), tiles },
});

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(
    `${new Date().toISOString()} places service listening on http://${info.address}:${info.port}`,
  ),
);
