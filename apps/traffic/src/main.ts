import { join } from "node:path";
import { serve } from "@hono/node-server";
import { config } from "./config.ts";
import { LiveTrafficWriter } from "./live-traffic.ts";
import { Matcher } from "./matcher.ts";
import { createApp } from "./server.ts";
import { createAutobahnSource } from "./sources/autobahn.ts";
import { createNdwSpeedSource, createNdwTravelTimeSource } from "./sources/ndw.ts";
import { createNdwClosuresSource } from "./sources/ndw-closures.ts";
import type { SourceContext, TrafficSource } from "./sources/types.ts";
import { TrafficState } from "./state.ts";
import { ValhallaClient } from "./valhalla.ts";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

const allSources: TrafficSource[] = [
  createAutobahnSource(),
  createNdwSpeedSource(),
  createNdwTravelTimeSource(),
  createNdwClosuresSource(),
];
const enabled =
  config.sources === "all"
    ? allSources
    : allSources.filter((s) => config.sources.split(",").includes(s.info.id));

const valhalla = new ValhallaClient(config.valhallaUrl, config.userAgent);
const matcher = new Matcher(
  valhalla,
  join(config.stateDir, "match-cache.sqlite"),
  config.matchConcurrency,
);
const live = new LiveTrafficWriter(config.trafficTar);
const state = new TrafficState();
for (const source of enabled) state.register(source);

const ctx: SourceContext = { userAgent: config.userAgent, matcher, log, now: Date.now };

// Take the writer lock and reset the archive *before* anything else, so leftovers of a
// crashed previous run are gone even if no feed can be polled right now.
try {
  live.init();
} catch (err) {
  log(`fatal: ${(err as Error).message}`);
  process.exit(1);
}
if (live.status.lastReset) {
  const r = live.status.lastReset;
  log(
    `live traffic: reset archive (${r.slotsCleared} stale slots, ${r.bytesWritten} bytes written)`,
  );
}

/** Expires stale sources and writes the merged speeds into traffic.tar. */
function syncLiveTraffic() {
  state.expire(Date.now());
  const speeds = state.edgeSpeeds();
  const changed = live.apply(speeds);
  if (live.status.error) log(`live traffic: ${live.status.error}`);
  else if (changed)
    log(
      `live traffic: ${speeds.size} edges (${live.status.closedEdges} closed), ${changed} changed`,
    );
}

let writeTimer: NodeJS.Timeout | undefined;
/** Debounced sync right after a successful poll. */
function scheduleLiveWrite() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(syncLiveTraffic, 2000);
}

// Safety net independent of poll success: during a network outage every poll fails, but
// expired snapshots (and their closures) must still be removed from the router.
setInterval(() => {
  live.heartbeat();
  syncLiveTraffic();
}, 30_000).unref();

async function runSource(source: TrafficSource) {
  const started = Date.now();
  state.markAttempt(source.info.id, started);
  try {
    const snapshot = await source.poll(ctx);
    state.update(source.info.id, snapshot, Date.now());
    log(
      `${source.info.id}: ${snapshot.itemCount} items, ${snapshot.matchedCount} matched, ` +
        `${snapshot.edgeSpeeds.size} edges in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    scheduleLiveWrite();
  } catch (err) {
    state.markError(source.info.id, err as Error);
    log(`${source.info.id}: poll failed: ${(err as Error).message}`);
  } finally {
    setTimeout(() => void runSource(source), source.info.pollIntervalS * 1000).unref();
  }
}

async function waitForValhalla() {
  for (let attempt = 0; ; attempt++) {
    try {
      const status = await valhalla.status();
      // a rebuilt graph has new edge ids: drop map-matching results of the old build
      const build = String(status.tileset_last_modified ?? "unknown");
      if (matcher.setGraphVersion(build))
        log(`routing graph changed (build ${build}) — match cache cleared`);
      return;
    } catch {
      if (attempt === 0) log(`waiting for Valhalla at ${config.valhallaUrl} ...`);
      if (attempt >= 30) {
        log("Valhalla not reachable — starting anyway (no map matching until it is up)");
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const app = createApp({ state, live, matcher });
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  log(`traffic service listening on http://${info.address}:${info.port}`),
);

await waitForValhalla();
for (const source of enabled) void runSource(source);

function shutdown() {
  log("shutting down — clearing live traffic written by this process");
  live.clearAll();
  live.close();
  matcher.close();
  server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
