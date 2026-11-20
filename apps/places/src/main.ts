import { serve } from "@hono/node-server";
import { ChargingStore } from "./charging/store.ts";
import { config } from "./config.ts";
import { NoteLimiter } from "./notes.ts";
import { ImageCache } from "./proxy.ts";
import { createApp } from "./server.ts";

const images = new ImageCache(config.cacheDir, config.cacheMaxBytes, config.userAgent);
images.prune();
// live EV charging availability; PLACES_CHARGING=0 disables polling the feeds
const charging = new ChargingStore(config.userAgent);
if (process.env.PLACES_CHARGING !== "0") charging.start();
const app = createApp({
  charging,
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
