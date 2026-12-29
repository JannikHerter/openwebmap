import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { terrainHeight } from "@openwebmap/shared/terrain";
import { AirGradient } from "./air/airgradient.ts";
import { EeaStore } from "./air/eea.ts";
import { IrcelStore } from "./air/irceline.ts";
import { NationalAir } from "./air/national.ts";
import { AirQualityStore } from "./air/uba.ts";
import { AndroidReleases } from "./android-release.ts";
import { EcoMovementFeed } from "./charging/ecomovement.ts";
import { liveFeeds } from "./charging/live-feed.ts";
import { OcpdbFeed } from "./charging/ocpdb-feed.ts";
import { REGIONAL, RegionalFeed } from "./charging/regional-feeds.ts";
import { ChargingStore } from "./charging/store.ts";
import { config } from "./config.ts";
import { FacilityStore } from "./facilities/store.ts";
import { askIdle, type FeedReader, statusOf } from "./feeds.ts";
import { ComplaintLog } from "./fuel/complaints.ts";
import { FuelStore } from "./fuel/store.ts";
import {
  type Coverage,
  HISTORIC_SOURCES,
  HISTORIC_YEARS,
  IMAGERY_SOURCES,
  resolveSources,
} from "./imagery.ts";
import { TileCache } from "./imagery-cache.ts";
import { LiveShares } from "./live.ts";
import { NoteLimiter } from "./notes.ts";
import { OccupancyStore } from "./occupancy/store.ts";
import { zurichPools } from "./occupancy/zurich.ts";
import { OccupancyHistory } from "./occupancy-history.ts";
import { OfflineCorridors } from "./offline-corridor.ts";
import { OfflineFiles } from "./offline-files.ts";
import { ParkingStore } from "./parking.ts";
import { LinkPreviews } from "./preview/service.ts";
import { ImageCache } from "./proxy.ts";
import { aroundArea } from "./radar/area.ts";
import { DpcRadar } from "./radar/dpc.ts";
import { ForeignRadar } from "./radar/foreign.ts";
import { OperaRadar } from "./radar/opera.ts";
import { type RadarOutlines, RadarService } from "./radar.ts";
import { onRegionChange, region, servedCountries, watchRegion } from "./region.ts";
import { ReviewMirror } from "./reviews.ts";
import { createApp } from "./server.ts";
import { refreshPanoramaxInstances } from "./street.ts";
import { WarningStore } from "./weather/dwd.ts";
import { MeteoAlarm, OWN_FEEDS } from "./weather/meteoalarm.ts";
import { MetnoForecasts } from "./weather/metno.ts";
import { ForecastService, firstHeight, valhallaHeight } from "./weather/mosmix.ts";
import { NationalWarnings } from "./weather/national.ts";
import { loadOsmAreas } from "./weather/osm-areas.ts";
import { shapeOf } from "./weather/shapes.ts";
import { WeatherMap } from "./weather/weather-map.ts";

// what reads the feeds that are on, for /v1/sources
const readers: FeedReader[] = [];

const images = new ImageCache(config.cacheDir, config.cacheMaxBytes, config.userAgent);
void images.prune().catch(() => {});
// live EV charging availability; PLACES_CHARGING=0 disables polling the feeds
const charging = new ChargingStore(config.userAgent, fetch, config.cacheDir);
if (process.env.PLACES_CHARGING !== "0") {
  charging.start();
  readers.push(charging);
  const startFeed = (feed: FeedReader & { start(): void }) => {
    feed.start();
    readers.push(feed);
  };
  // Germany's live states via MobiData BW (ocpdb.ts); PLACES_CHARGING_OCPDB=0 leaves it out
  if (process.env.PLACES_CHARGING_OCPDB !== "0")
    startFeed(new OcpdbFeed(charging, config.userAgent, fetch, config.cacheDir));
  // France's, Finland's, Lithuania's, Ireland's, Greece's and Switzerland's, each while we serve
  // the country
  for (const feed of liveFeeds(charging, servedCountries, config.userAgent, config.cacheDir))
    startFeed(feed);
  for (const source of REGIONAL)
    if (process.env[`PLACES_CHARGING_${source.toUpperCase()}`] !== "0")
      startFeed(
        new RegionalFeed(source, charging, servedCountries, config.userAgent, config.cacheDir),
      );
  // Belgium's charge points (Eco-Movement, CC BY 4.0), only with their API token
  const ecoMovementToken = process.env.PLACES_ECOMOVEMENT_TOKEN?.trim();
  if (ecoMovementToken)
    startFeed(
      new EcoMovementFeed(charging, ecoMovementToken, config.userAgent, fetch, config.cacheDir),
    );
}
const facilities = new FacilityStore();
if (process.env.PLACES_FACILITIES !== "0") {
  facilities.start(config.userAgent);
  readers.push(facilities);
}
// live parking occupancy (DE: MobiData BW, NL: RDW, BE: Ghent); PLACES_PARKING=0 disables it.
// The counts also teach the "usually busy" charts (parking-history.json): all RDW facilities
// are counted every 15 minutes for them; PLACES_PARKING_COUNT_NL=0 turns that off (Dutch car
// parks then learn nothing new; charts already learnt stay)
const parkingHistory = new OccupancyHistory(join(config.cacheDir, "parking-history.json"));
const parking = new ParkingStore(config.userAgent, fetch, config.cacheDir, parkingHistory);
if (process.env.PLACES_PARKING !== "0") {
  const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);
  parkingHistory.start(log);
  parking.start(log, { countNl: process.env.PLACES_PARKING_COUNT_NL !== "0" });
  readers.push(parking);
}
// how busy other places are, one adapter per publisher; PLACES_OCCUPANCY=0 disables polling
const occupancy = new OccupancyStore([zurichPools], join(config.cacheDir, "venue-history.json"));
if (process.env.PLACES_OCCUPANCY !== "0") {
  occupancy.start(config.userAgent, (msg) => console.log(`${new Date().toISOString()} ${msg}`));
  readers.push(occupancy);
}
// `docker stop` sends SIGTERM to node as PID 1, which ignores it without a handler (Docker
// then kills it after 10 s): save the histories and exit at once instead
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    parkingHistory.save();
    occupancy.history.save();
    process.exit(0);
  });
// fuel prices: official caps (BE: Statbel, LU: STATEC) and every station's own where the state
// publishes them (fuel/feeds.ts), in the countries we serve; PLACES_FUEL=0 disables polling.
// German station prices need the MTS-K approval: until then PLACES_FUEL_EXAMPLE=<dir> loads
// the hand-written example (apps/places/test/fixtures), marked as such in the UI
const fuel = new FuelStore(config.userAgent, fetch, servedCountries);
if (process.env.PLACES_FUEL !== "0") {
  fuel.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
  readers.push(fuel);
}
if (process.env.PLACES_FUEL_EXAMPLE)
  console.log(`fuel example: ${fuel.loadExample(process.env.PLACES_FUEL_EXAMPLE)} stations`);
// Read the region before selecting the countries for the first EEA request.
watchRegion(config.regionFile, (msg) => console.log(`${new Date().toISOString()} ${msg}`));
// Hourly air quality. PLACES_AIR=0 disables all feeds.
const sensors = new AirGradient(config.userAgent);
const eea = new EeaStore(config.userAgent);
const nationalAir = new NationalAir(eea, config.userAgent);
const air = new AirQualityStore(config.userAgent);
const airBe = new IrcelStore(config.userAgent);
if (process.env.PLACES_AIR !== "0") {
  air.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
  airBe.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
  readers.push(air, airBe);
  if (process.env.PLACES_AIR_EEA !== "0") {
    eea.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
    readers.push(eea);
  }
  if (process.env.PLACES_AIR_SENSORS !== "0") {
    sensors.start();
    readers.push(sensors);
  }
  if (process.env.PLACES_AIR_NATIONAL !== "0") {
    nationalAir.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
    readers.push(nationalAir);
  }
}
// the ground height of a place, for its weather station (ADR 0017)
const terrain = terrainHeight(config.terrainFile);
// a copy of the region's open reviews (Mangrove), so place cards and result lists don't each
// search Mangrove; PLACES_REVIEWS_MIRROR=0 goes back to a search per place card
const reviewMirror =
  process.env.PLACES_REVIEWS_MIRROR !== "0" ? new ReviewMirror(config.userAgent) : undefined;
reviewMirror?.start((msg) => console.log(`${new Date().toISOString()} ${msg}`));
if (reviewMirror) readers.push(reviewMirror);
const coverage = JSON.parse(
  readFileSync(join(import.meta.dirname, "imagery-coverage.json"), "utf8"),
) as Coverage;
// official weather warnings (DE: DWD, NL: KNMI, AT: GeoSphere, LU: MeteoLux, whose two
// regions divide the country's outline); PLACES_WARNINGS=0 disables polling
//
// The region's other countries come from MeteoAlarm; PLACES_METEOALARM=0 leaves them out.
// Areas named only by a code get their outline from OSM where it has them (osm-areas.ts);
// PLACES_METEOALARM_AREAS=1 also takes EUMETNET's: not without its permission
// (docs/data-sources/licence-requests.md)
const meteoalarm = new MeteoAlarm(servedCountries(), config.userAgent, fetch, loadOsmAreas());
const national = new NationalWarnings(servedCountries(), config.userAgent);
onRegionChange(() => {
  meteoalarm.serve(servedCountries());
  national.serve(servedCountries());
});
const outlines = (own: boolean) =>
  Object.entries(coverage)
    .filter(([code]) => OWN_FEEDS.includes(code.slice(0, 2).toLowerCase()) === own)
    .flatMap(([, rings]) => rings.map((ring) => shapeOf([[Float32Array.from(ring.flat())]])));
const warnings = new WarningStore(
  config.userAgent,
  fetch,
  coverage.LU ?? [],
  { store: meteoalarm, national, own: outlines(true), asked: outlines(false) },
  join(config.cacheDir, "knmi-warnings.json.gz"),
);
if (process.env.PLACES_WARNINGS !== "0") {
  warnings.start();
  national.start();
  readers.push(warnings, national);
  if (process.env.PLACES_METEOALARM !== "0") {
    meteoalarm.start(process.env.PLACES_METEOALARM_AREAS === "1", (msg) =>
      console.log(`${new Date().toISOString()} ${msg}`),
    );
    readers.push(meteoalarm);
  }
}
const tiles = new TileCache({
  dir: join(config.cacheDir, "imagery"),
  maxBytes: config.imagery.cacheMaxBytes,
  ttlMs: config.imagery.ttlMs,
  userAgent: config.userAgent,
  concurrency: config.imagery.concurrency,
  ratePerSecond: config.imagery.ratePerSecond,
});
void tiles.prune();
// Switzerland's and Austria's own rain products drawn in; PLACES_RADAR_FOREIGN=0: DWD's alone
const radar = new RadarService(
  config.userAgent,
  undefined,
  process.env.PLACES_RADAR_FOREIGN !== "0"
    ? {
        radar: new ForeignRadar(config.userAgent),
        outlines: { CH: coverage.CH, LI: coverage.LI, AT: coverage.AT } as RadarOutlines,
      }
    : undefined,
  // Europe's radars (EUMETNET OPERA) where those three have nothing; PLACES_RADAR_OPERA=0: not
  process.env.PLACES_RADAR_OPERA !== "0"
    ? {
        radar: new OperaRadar(config.userAgent),
        around: () => aroundArea(region()),
        dpc: new DpcRadar(config.userAgent),
      }
    : undefined,
);
const forecast = new ForecastService(
  config.userAgent,
  fetch,
  firstHeight((lon, lat) => terrain.at(lon, lat), valhallaHeight(config.valhallaUrl)),
  new MetnoForecasts(config.userAgent),
);
// wind and temperature on the map (DWD's model ICON-EU); PLACES_WEATHER_MAP=0 leaves them out
const weatherMap =
  process.env.PLACES_WEATHER_MAP !== "0"
    ? new WeatherMap(join(config.cacheDir, "weather-map"), config.userAgent)
    : undefined;
// asked while someone looks; and by us when nobody has for an hour
readers.push(radar, forecast, ...(weatherMap ? [weatherMap] : []));
const askFeeds = () =>
  void askIdle([
    ...radar.onDemand(),
    ...forecast.onDemand(),
    ...(weatherMap ? weatherMap.onDemand() : []),
  ]);
setTimeout(askFeeds, 60_000).unref();
setInterval(askFeeds, 5 * 60_000).unref();
const app = createApp({
  feeds: () => statusOf(readers),
  // shared place links' previews in messengers (src/preview)
  previews: new LinkPreviews(config.preview),
  ...(config.preview.publicOrigin ? { publicOrigin: config.preview.publicOrigin } : {}),
  // the offline region files that are recipes (PLACES_OFFLINE_DIR)
  offline: new OfflineFiles(config.offlineDir),
  // … and the area around a route, from the same archives
  corridors: new OfflineCorridors(config.offlineDir),
  charging,
  parking,
  facilities,
  occupancy,
  fuel,
  // "wrong data" reports at stations, kept with the cache (a volume in Docker)
  fuelComplaints: {
    log: new ComplaintLog(join(config.cacheDir, "fuel-complaints.jsonl")),
    limiter: new NoteLimiter(10, 1000),
  },
  warnings,
  air: [air, airBe],
  eea,
  national: nationalAir,
  sensors,
  // at most 10 new shares per client and hour
  live: { shares: new LiveShares(), limiter: new NoteLimiter(config.liveSharesPerHour, 20_000) },
  // notes with a link: 2 per client and hour, 50 a day in total (ADR 0006)
  notes: { limiter: new NoteLimiter(), linkLimiter: new NoteLimiter(2, 50), osmApi: config.osmApi },
  // a review is public for good: few per person, and a daily cap across everyone
  reviewWrites: { limiter: new NoteLimiter(10, 500) },
  ...(reviewMirror ? { reviewMirror } : {}),
  radar,
  ...(weatherMap ? { weatherMap } : {}),
  android: new AndroidReleases(config.androidRepo, config.userAgent),
  forecast,
  userAgent: config.userAgent,
  secret: config.secret,
  publicPrefix: config.publicPrefix,
  images,
  imagery: {
    sources: resolveSources(IMAGERY_SOURCES, coverage, config.imagery.enable),
    tiles,
    history: new Map(
      resolveSources(HISTORIC_SOURCES, coverage).map((r, i) => [HISTORIC_YEARS[i] as number, r]),
    ),
  },
});

// the Panoramax federation's instances, for the image proxy's allow list (new ones appear)
const loadInstances = () =>
  refreshPanoramaxInstances(async (url) => {
    const res = await fetch(url, {
      headers: { "user-agent": config.userAgent, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return res.json();
  }).catch((err: unknown) => {
    console.warn(`${new Date().toISOString()} panoramax instances: ${String(err)}`);
    return 0;
  });
// without the list most of Belgium's and Germany's pictures are dropped: retry until it arrives
const firstLoad = async () => {
  if (!(await loadInstances())) setTimeout(firstLoad, 5 * 60_000).unref();
};
void firstLoad();
setInterval(loadInstances, 24 * 3600_000).unref();

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(
    `${new Date().toISOString()} places service listening on http://${info.address}:${info.port}`,
  ),
);
