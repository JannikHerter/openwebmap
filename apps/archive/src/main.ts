import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { config } from "./config.ts";
import { EventsRecorder } from "./events.ts";
import { FlowRecorder } from "./flow.ts";
import { type Job, runEvery } from "./schedule.ts";
import { type Service, service } from "./service.ts";
import { TRAFFIC } from "./sources.ts";
import { TripsRecorder } from "./trips.ts";
import { Budget, StreamWriter } from "./writer.ts";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

const budget = new Budget({
  dir: config.dir,
  maxBytes: config.maxGb * 1e9,
  minFreeBytes: config.minFreeGb * 1e9,
});
await budget.init();
log(`archive in ${config.dir}: ${(budget.bytes / 1e9).toFixed(2)} GB of ${config.maxGb} GB`);

const writer = (stream: string, per?: "month") =>
  new StreamWriter(join(config.dir, stream), budget, per);

const traffic = service(config.trafficUrl);
const jobs: Job[] = [];
for (const [source, what] of Object.entries(TRAFFIC)) {
  if (what === null) continue;
  const name = `${what}/${source}`;
  if (what === "events") {
    const recorder = new EventsRecorder(traffic, source, writer(name));
    jobs.push({ name, record: (now) => recorder.record(now) });
  } else {
    const roads = `shapes/${source}`;
    const recorder = new FlowRecorder(traffic, source, writer(name), writer(roads, "month"));
    await recorder.init(join(config.dir, roads));
    jobs.push({ name, record: (now) => recorder.record(now) });
  }
}
const stopTraffic = runEvery(config.trafficIntervalS * 1000, () => jobs, log);

/** Trips of the realtime feeds the transit service relays now (the daily import changes them). */
const trips = new Map<string, TripsRecorder>();
const transit = service(config.transitUrl);

async function feedsOf(relay: Service): Promise<string[]> {
  const res = await relay.get("/health");
  const health = (await res?.json()) as { realtime?: Array<{ id: string }> } | undefined;
  return health?.realtime?.map((f) => f.id) ?? [];
}

const tripJobs = async (): Promise<Job[]> => {
  const jobs: Job[] = [];
  let feeds: string[] = [];
  try {
    feeds = await feedsOf(transit);
  } catch (e) {
    jobs.push({ name: "realtime feeds", record: () => Promise.reject(e) });
  }
  for (const id of feeds)
    if (!trips.has(id)) trips.set(id, new TripsRecorder(transit, id, writer(`trips/${id}`)));
  for (const [id, recorder] of trips)
    jobs.push({
      name: `trips/${id}`,
      // a feed that is gone may still have ended trips to write
      record: async (now) =>
        feeds.includes(id) ? recorder.record(now) : recorder.flush(now).then(() => false),
    });
  return jobs;
};
const stopTrips = runEvery(config.tripsIntervalS * 1000, tripJobs, log);

/** Unhealthy when nothing was written for this long (trips are every 30 min), or nothing may be. */
const STUCK_MS = 45 * 60_000;
const started = Date.now();

const server = createServer((req, res) => {
  const now = Date.now();
  const last = Math.max(started, budget.wroteAt);
  const problem = budget.problem ?? (now - last > STUCK_MS ? "nothing recorded" : undefined);
  const found = req.url === "/health";
  const body = found
    ? {
        ok: !problem,
        ...(problem && { problem }),
        bytes: budget.bytes,
        rssMb: Math.round(process.memoryUsage.rss() / 1e6),
        trips: Object.fromEntries([...trips].map(([id, r]) => [id, r.size])),
        streams: { ...stopTraffic.status(), ...stopTrips.status() },
      }
    : { error: "not found" };
  res.writeHead(found ? (problem ? 503 : 200) : 404, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
});
server.listen(config.port, config.host, () =>
  log(`archive: health on http://${config.host}:${config.port}/health`),
);

async function shutdown() {
  server.close();
  // Docker waits for 30 s (stop_grace_period): not for a service that doesn't answer (up to 60 s)
  await Promise.race([Promise.all([stopTraffic(), stopTrips()]), setTimeout(10_000)]);
  // one after another: they are written in a few seconds
  for (const [id, recorder] of trips)
    await recorder.stop(Date.now()).catch((e) => log(`trips/${id}: ${(e as Error).message}`));
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
