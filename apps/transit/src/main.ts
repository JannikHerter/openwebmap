import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { RateLimiter } from "@openwebmap/shared/limits";
import { config } from "./config.ts";
import { GbfsPoller, loadFeedList } from "./gbfs/poller.ts";
import { GbfsStore } from "./gbfs/store.ts";
import { Motis } from "./motis.ts";
import { RentalPlanner } from "./rental.ts";
import { createApp } from "./server.ts";
import { Limiter, Valhalla } from "./valhalla.ts";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

const valhalla = new Valhalla(
  {
    baseUrl: config.valhallaUrl,
    walkSpeed: config.walkSpeed,
    bikeSpeed: config.bikeSpeed,
    bikeValhallaKmh: config.bikeValhallaKmh,
  },
  new Limiter(config.valhallaConcurrency),
);
const motis = new Motis(config.motisUrl);

// Shared vehicles: polled live, or (for comparisons) a frozen snapshot of the feeds
let store: GbfsStore | undefined;
if (config.gbfsSnapshot) {
  store = await GbfsStore.fromSnapshot(config.gbfsSnapshot);
  log(`GBFS snapshot ${config.gbfsSnapshot}`);
} else if (existsSync(config.gbfsFeeds)) {
  const feeds = await loadFeedList(config.gbfsFeeds);
  store = new GbfsStore();
  new GbfsPoller({ feeds, store, userAgent: config.userAgent, log }).start();
  log(`GBFS: polling ${feeds.length} feeds`);
} else log(`GBFS: no feed list at ${config.gbfsFeeds}, no shared vehicles`);

const app = createApp({
  motis,
  valhalla,
  ...(store
    ? { rental: new RentalPlanner(store, motis, valhalla), sharingStatus: () => store?.status() }
    : {}),
  limits: {
    plans: new RateLimiter(config.limits.planBurst, config.limits.planRate),
    sharing: new RateLimiter(config.limits.sharingBurst, config.limits.sharingRate),
  },
  maxPrePostS: config.maxPrePostS,
  maxDirectS: config.maxDirectS,
});

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  log(
    `transit service on :${info.port} (MOTIS ${config.motisUrl}, Valhalla ${config.valhallaUrl})`,
  ),
);
