import { serve } from "@hono/node-server";
import { Budget } from "./budget.ts";
import { config } from "./config.ts";
import { createApp } from "./server.ts";

const app = createApp({
  upstreams: config.upstreams,
  offers: config.offers,
  live: config.live,
  limits: config.limits,
  site: config.site,
  blocked: config.blocked,
  ...(config.compatDir ? { compatDir: config.compatDir } : {}),
  ...(config.keptDir ? { keptDir: config.keptDir } : {}),
  budget: new Budget(config.budget),
  traffic: new Budget(config.traffic),
});
serve({ fetch: app.fetch, port: config.port }, ({ port }) =>
  console.log(
    `${new Date().toISOString()} platform on :${port}, offers ${[...config.offers].join(", ") || "nothing"}`,
  ),
);

// node as a container's first process ignores SIGTERM without a handler: every deploy would wait
// for Docker's ten seconds. Nothing here has to be saved
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
