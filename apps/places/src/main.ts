import { serve } from "@hono/node-server";
import { config } from "./config.ts";
import { ImageCache } from "./proxy.ts";
import { createApp } from "./server.ts";

const images = new ImageCache(config.cacheDir, config.cacheMaxBytes, config.userAgent);
images.prune();
const app = createApp({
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
