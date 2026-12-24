import { serve } from "@hono/node-server";
import { Budget } from "./budget.ts";
import { config } from "./config.ts";
import { createApp } from "./server.ts";

const app = createApp({
  upstreams: config.upstreams,
  offers: config.offers,
  live: config.live,
  ...(config.compatDir ? { compatDir: config.compatDir } : {}),
  budget: new Budget(config.budget),
  maps: new Budget(config.maps),
});
serve({ fetch: app.fetch, port: config.port }, ({ port }) =>
  console.log(
    `${new Date().toISOString()} platform on :${port}, offers ${[...config.offers].join(", ") || "nothing"}`,
  ),
);
