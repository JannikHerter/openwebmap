import { serve } from "@hono/node-server";
import { ChargingStore } from "./charging/store.ts";
import { config } from "./config.ts";
import { NoteLimiter } from "./notes.ts";
import { ImageCache } from "./proxy.ts";
import { createApp } from "./server.ts";
import { WarningStore } from "./weather/dwd.ts";

const images = new ImageCache(config.cacheDir, config.cacheMaxBytes, config.userAgent);
images.prune();
// live EV charging availability; PLACES_CHARGING=0 disables polling the feeds
const charging = new ChargingStore(config.userAgent, fetch, config.cacheDir);
if (process.env.PLACES_CHARGING !== "0") charging.start();
// official weather warnings (DE: DWD); PLACES_WARNINGS=0 disables polling
const warnings = new WarningStore(config.userAgent);
if (process.env.PLACES_WARNINGS !== "0") warnings.start();
const app = createApp({
  charging,
  warnings,
  notes: { limiter: new NoteLimiter(), osmApi: config.osmApi },
  userAgent: config.userAgent,
  secret: config.secret,
  publicPrefix: config.publicPrefix,
  images,
});

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(
    `${new Date().toISOString()} places service listening on http://${info.address}:${info.port}`,
  ),
);
