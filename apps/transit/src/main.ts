import { existsSync, watchFile } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { RateLimiter } from "@openwebmap/shared/limits";
import { terrainHeight } from "@openwebmap/shared/terrain";
import { Airports } from "./airports.ts";
import { config } from "./config.ts";
import { loadCredits } from "./credits.ts";
import { EndedStops } from "./ended.ts";
import { loadStationExits } from "./exits.ts";
import { withinServiceHours } from "./gbfs/bikes.ts";
import { loadFeedList } from "./gbfs/poller.ts";
import { pollInWorker } from "./gbfs/polling.ts";
import { GbfsStore } from "./gbfs/store.ts";
import type { FeedConfig } from "./gbfs/types.ts";
import { feedDomain } from "./gbfs/urls.ts";
import { groundHeights } from "./heights.ts";
import { HikingRoutes } from "./hikes.ts";
import { Motis } from "./motis.ts";
import { loadOccupancy } from "./occupancy.ts";
import { CarParks } from "./parkride.ts";
import { timetableRange } from "./reach.ts";
import { copiesDir, loadRtFeedList, loadRtHostGaps, RtRelay } from "./realtime.ts";
import { RentalPlanner } from "./rental.ts";
import { prepareInWorker } from "./rt-worker.ts";
import { type AppDeps, createApp } from "./server.ts";
import { sharingCredits, sharingPublishers } from "./sharing-credits.ts";
import { loadShortTransfers } from "./short-transfers.ts";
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
const shortTransfers = loadShortTransfers(join(dirname(config.credits), "short-transfers.sqlite"));
const motis = new Motis(config.motisUrl, undefined, undefined, shortTransfers);

// Shared vehicles, polled live
let store: GbfsStore | undefined;
let sharingFeeds: FeedConfig[] = [];
if (existsSync(config.gbfsFeeds)) {
  sharingFeeds = await loadFeedList(config.gbfsFeeds, config.gbfsHeaders);
  // (apart, so that a service from before the headers never asks these publishers without)
  const withHeader = join(dirname(config.gbfsFeeds), "gbfs-header-feeds.json");
  if (existsSync(withHeader))
    sharingFeeds.push(...(await loadFeedList(withHeader, config.gbfsHeaders)));
  store = new GbfsStore();
  pollInWorker({ feeds: sharingFeeds, store, userAgent: config.userAgent, log });
  log(`GBFS: ${sharingFeeds.length} feeds, polled while somebody plans near them`);
} else log(`GBFS: no feed list at ${config.gbfsFeeds}, no shared vehicles`);

// Park and ride: car parks from OSM (scripts/data/build-overlays.sh)
const carParks = await CarParks.load(config.carParks);
log(
  carParks.size
    ? `park and ride: ${carParks.size} car parks`
    : `park and ride: no car parks at ${config.carParks}`,
);

// A plan to an airport goes to its terminal (scripts/data/build-venues.sh)
const airports = await Airports.load(config.venues);
log(
  airports.size
    ? `airports: ${airports.size} with terminals`
    : `airports: no outlines at ${config.venues}`,
);

// Realtime feeds for MOTIS, fetched one after another per publisher (realtime.ts)
let realtime: RtRelay | undefined;
if (config.rtFeeds && existsSync(config.rtFeeds)) {
  const feeds = await loadRtFeedList(config.rtFeeds);
  if (feeds.length) {
    realtime = new RtRelay({
      prepare: prepareInWorker(join(dirname(config.rtFeeds), "gtfsrt.sqlite")),
      enturClient: config.gbfsHeaders["ET-Client-Name"].value || "openwebmap-transit",
      feeds,
      userAgent: config.userAgent,
      // (the fallback: in the container the same after every restart, nothing piles up)
      dir: copiesDir(config.rtDir, join(tmpdir(), `owm-gtfs-rt-${process.pid}`), log),
      hostGapS: config.rtHostGapS,
      // written next to the list (scripts/data/import-transit.sh)
      hostGaps: await loadRtHostGaps(join(dirname(config.rtFeeds), "gtfsrt-hosts.json")),
      log,
    });
    const restored = await realtime.restore();
    realtime.start();
    log(
      `GTFS-RT: relaying ${feeds.length} feeds to MOTIS, ${restored} of them from before the restart`,
    );
  }
} else if (config.rtFeeds)
  log(`GTFS-RT: no feed list at ${config.rtFeeds}, MOTIS fetches realtime itself`);
else log("GTFS-RT: no relay (TRANSIT_RT_FEEDS_FILE not set)");

const stationExits = await loadStationExits(config.stationExits);
log(`station exits: ${stationExits.size} platforms from ${config.stationExits}`);

const credits = loadCredits(config.credits);
log(`credits: ${credits.length} timetables from ${config.credits}`);

// MOTIS' own settings, next to the publishers (none: nobody is told that a day is out of range)
const motisConfig = await readFile(join(dirname(config.credits), "config.yml"), "utf8").catch(
  () => "",
);

const deps: AppDeps = {
  credits,
  served: { publishers: config.served, transferTimes: config.transferTimes },
  timetable: timetableRange(motisConfig),
  addOccupancy: loadOccupancy(config.occupancy, log),
  endedStops: EndedStops.load(join(dirname(config.credits), "ended-stops.sqlite"), log),
  motis,
  valhalla,
  stationExits,
  ...(store
    ? {
        rental: new RentalPlanner(store, motis, valhalla),
        rentalOpen: withinServiceHours(sharingFeeds),
        sharingStatus: () => store?.status() ?? [],
        sharingHosts: new Map(sharingFeeds.map((f) => [f.id, feedDomain(f.url)])),
        sharingCredits: sharingCredits(sharingFeeds),
        sharingPublishers: () => sharingPublishers(sharingFeeds, store?.status() ?? []),
      }
    : {}),
  ...(realtime ? { realtime } : {}),
  ...(carParks.size ? { carParks } : {}),
  airports,
  hikeTimetable: config.hikeTimetable,
  // the hiking Stages' climb: the terrain archive, Valhalla's /height where it has none
  heights: groundHeights(terrainHeight(config.terrainFile), valhalla),
  limits: {
    plans: new RateLimiter(config.limits.planBurst, config.limits.planRate),
    sharing: new RateLimiter(config.limits.sharingBurst, config.limits.sharingRate),
  },
  maxSearches: config.motisSearches,
  maxFarSearches: config.motisFarSearches,
  maxPrePostS: config.maxPrePostS,
  maxDirectS: config.maxDirectS,
};
// a region build replaces the car parks with the overlays (data/tiles): taken in without a restart
watchFile(config.carParks, { interval: 10 * 60_000, persistent: false }, async () => {
  const next = await CarParks.load(config.carParks);
  deps.carParks = next.size ? next : undefined;
  log(`park and ride: reloaded, ${next.size} car parks`);
});
watchFile(config.venues, { interval: 10 * 60_000, persistent: false }, async () => {
  deps.airports = await Airports.load(config.venues);
  log(`airports: reloaded, ${deps.airports.size} with terminals`);
});
watchFile(config.hikingRoutes, { interval: 10 * 60_000, persistent: false }, async () => {
  const next = await HikingRoutes.load(config.hikingRoutes, log);
  deps.hikingRoutes = next.size ? next : undefined;
  log(`hikes: reloaded, ${next.size} hiking routes`);
});
const app = createApp(deps);

// No SIGTERM handler, on purpose: node as PID 1 then runs on for the 10 s Docker gives it. An
// import restarts MOTIS at the same time, which is back after 1 s and asks for its realtime feeds.
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  log(
    `transit service on :${info.port} (MOTIS ${config.motisUrl}, Valhalla ${config.valhallaUrl})`,
  ),
);

// Hikes by public transport: the waymarked hiking routes (scripts/data/build-overlays.sh). Europe's
// take 6 s, and each import restarts this service: only hikes wait for them, plans go on meanwhile.
deps.hikingRoutes = HikingRoutes.load(config.hikingRoutes, log).then((routes) => {
  log(
    routes.size
      ? `hikes: ${routes.size} hiking routes`
      : `hikes: no hiking routes at ${config.hikingRoutes}`,
  );
  return routes;
});
