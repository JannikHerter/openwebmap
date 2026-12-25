import { join } from "node:path";
import { serve } from "@hono/node-server";
import { describeError } from "@openwebmap/shared/errors";
import { config } from "./config.ts";
import { waitForSlowHosts } from "./connect.ts";
import { enabledSources } from "./enabled.ts";
import { LiveTrafficThread } from "./live-thread.ts";
import { Matcher } from "./matcher.ts";
import { createApp } from "./server.ts";
import { createA22Source } from "./sources/a22.ts";
import { createAutobahnSource } from "./sources/autobahn.ts";
import { createBarcelonaFlowSource } from "./sources/barcelona-flow.ts";
import { createBisonFuteSource } from "./sources/bison-fute.ts";
import { createBisonFuteFlowSource } from "./sources/bison-fute-flow.ts";
import { createBwIncidentsSource } from "./sources/bw-incidents.ts";
import { createBwRoadworksSource } from "./sources/bw-roadworks.ts";
import { createCitaSource } from "./sources/cita.ts";
import { createCitaFlowSource } from "./sources/cita-flow.ts";
import { createDgtSource } from "./sources/dgt.ts";
import { createDigitrafficSource } from "./sources/digitraffic.ts";
import { createDigitrafficTmsSource } from "./sources/digitraffic-tms.ts";
import { createEismoinfoSource } from "./sources/eismoinfo.ts";
import { createEismoinfoFlowSource } from "./sources/eismoinfo-flow.ts";
import {
  createBordeauxFlowSource,
  createRennesFlowSource,
  createStrasbourgFlowSource,
} from "./sources/french-cities-flow.ts";
import { createGipodSource } from "./sources/gipod.ts";
import { createHamburgSource } from "./sources/hamburg.ts";
import { createHamburgFlowSource } from "./sources/hamburg-flow.ts";
import { createMivSource } from "./sources/miv.ts";
import { createNdwSpeedSource, createNdwTravelTimeSource } from "./sources/ndw.ts";
import { createNdwBridgesSource } from "./sources/ndw-bridges.ts";
import { createNdwClosuresSource } from "./sources/ndw-closures.ts";
import { createSctSource } from "./sources/sct.ts";
import type { SourceContext, TrafficSource } from "./sources/types.ts";
import { createVegagerdinSource } from "./sources/vegagerdin.ts";
import { createVerkeerscentrumSource } from "./sources/verkeerscentrum.ts";
import { TrafficState } from "./state.ts";
import { ValhallaClient } from "./valhalla.ts";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

waitForSlowHosts();

const allSources: TrafficSource[] = [
  createAutobahnSource(),
  createNdwSpeedSource(),
  createNdwTravelTimeSource(),
  createNdwClosuresSource(),
  createNdwBridgesSource(),
  createCitaSource(),
  createVerkeerscentrumSource(),
  createGipodSource(),
  createBwRoadworksSource(),
  createBwIncidentsSource(),
  createHamburgSource(),
  createHamburgFlowSource(),
  createMivSource(),
  createCitaFlowSource(),
  createDgtSource(),
  createBisonFuteSource(),
  createBisonFuteFlowSource(),
  createBordeauxFlowSource(),
  createRennesFlowSource(),
  createStrasbourgFlowSource(),
  createDigitrafficSource(),
  createDigitrafficTmsSource(),
  createEismoinfoSource(),
  createEismoinfoFlowSource(),
  createVegagerdinSource(),
  createA22Source(),
  createBarcelonaFlowSource(),
  createSctSource(),
];
const enabled = enabledSources(allSources, config.sources, config.countries);

const valhalla = new ValhallaClient(config.valhallaUrl, config.userAgent);
const live = new LiveTrafficThread(
  {
    tarPath: config.trafficTar,
    tilesPath: config.valhallaTiles,
    sources: enabled.map((s) => s.info.id),
  },
  (err) => {
    log(`fatal: the live traffic thread failed: ${err.stack ?? err.message}`);
    process.exit(1);
  },
);
const state = new TrafficState();
for (const source of enabled) state.register(source);

// Take the writer lock and reset the archive *before* anything else, so leftovers of a
// crashed previous run are gone even if no feed can be polled right now.
try {
  await live.init();
} catch (err) {
  log(`fatal: ${(err as Error).message}`);
  process.exit(1);
}
// after the lock: it may convert the cache, which a service that runs already is using
const matcher = new Matcher(
  valhalla,
  join(config.stateDir, "match-cache.sqlite"),
  config.matchConcurrency,
);
const ctx: SourceContext = { userAgent: config.userAgent, matcher, log, now: Date.now };

if (live.status.shortcutIndex) {
  const s = live.status.shortcutIndex;
  log(`live traffic: shortcut lookup on ${s.tiles} level 0/1 tiles, opened in ${s.openMs} ms`);
} else if (live.status.shortcutIndexError) {
  log(`live traffic: no shortcuts, ${live.status.shortcutIndexError}`);
}
if (live.status.lastReset) {
  const r = live.status.lastReset;
  log(
    `live traffic: reset archive in ${r.ms} ms (${r.tilesScanned} tiles read, ${r.tilesSkipped} clean; ${r.slotsCleared} stale slots, ${r.bytesWritten} bytes written)`,
  );
}

/** Expires stale sources and writes the merged speeds into traffic.tar. */
function syncLiveTraffic() {
  for (const source of state.expire(Date.now())) live.drop(source);
  return live.write(({ edges, changed }) => {
    if (live.status.error) log(`live traffic: ${live.status.error}`);
    else if (changed)
      log(
        `live traffic: ${edges} edges (${live.status.closedEdges} closed), ${live.status.shortcutsWithTraffic} shortcuts (${live.status.closedShortcuts} closed), ${changed} changed`,
      );
  });
}

let writeTimer: NodeJS.Timeout | undefined;
/** Debounced sync right after a successful poll. */
function scheduleLiveWrite() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(syncLiveTraffic, 2000);
}

/**
 * Detects a rebuilt routing graph (new tileset build, or traffic.tar replaced on disk).
 * Edge ids of the old graph are meaningless then: drop cached matches and current edge
 * speeds, reset the new archive, and re-poll every source so it is matched again.
 */
let graphGeneration = 0;

async function checkGraph(): Promise<void> {
  // first: it waits for a write under way, and a swap during that must not be seen together
  // with the old build's answer
  const replaced = await live.fileReplaced();
  let build: string | undefined;
  try {
    build = String((await valhalla.status()).tileset_last_modified ?? "unknown");
  } catch {
    // Valhalla restarting: if the archive was replaced, stop writing until it is back
  }
  const changed = build !== undefined && matcher.setGraphVersion(build);
  if (!replaced && !changed) return;
  log(
    `routing graph changed (${[
      changed ? `build ${build}` : "",
      replaced ? "traffic.tar replaced" : "",
    ]
      .filter(Boolean)
      .join(", ")}) — match cache cleared, live traffic reset`,
  );
  // Valhalla down while the archive was swapped: invalidate the cache now, so the build
  // that comes up next counts as a change (and triggers a re-poll)
  if (build === undefined) matcher.setGraphVersion(`pending-${Date.now()}`);
  graphGeneration++;
  await live.reopen();
  if (changed) for (const source of enabled) repoll(source);
}

// Safety net independent of poll success: during a network outage every poll fails, but
// expired snapshots (and their closures) must still be removed from the router.
let checking = false;
setInterval(async () => {
  if (checking) return; // the thread is still busy with the last round's requests
  checking = true;
  await checkGraph();
  await syncLiveTraffic();
  checking = false;
}, 30_000).unref();

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();

/** Polls a source now instead of at its next scheduled time (unless a poll is running). */
function repoll(source: TrafficSource) {
  if (running.has(source.info.id)) return;
  clearTimeout(timers.get(source.info.id));
  void runSource(source);
}

async function runSource(source: TrafficSource) {
  running.add(source.info.id);
  const started = Date.now();
  const generation = graphGeneration;
  state.markAttempt(source.info.id, started);
  let stale = false;
  try {
    const snapshot = await source.poll(ctx);
    // matched against a graph that was replaced meanwhile: keep the events, not the edges
    stale = generation !== graphGeneration;
    if (stale) snapshot.edgeSpeeds = new Map();
    state.update(source.info.id, snapshot, Date.now());
    live.set(source.info.id, snapshot.edgeSpeeds);
    log(
      `${source.info.id}: ${snapshot.itemCount} items, ${snapshot.matchedCount} matched, ` +
        `${snapshot.edgeSpeeds.size} edges in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    scheduleLiveWrite();
  } catch (err) {
    state.markError(source.info.id, err);
    log(`${source.info.id}: poll failed: ${describeError(err)}`);
  } finally {
    running.delete(source.info.id);
    const delayS = stale ? 5 : source.info.pollIntervalS;
    timers.set(source.info.id, setTimeout(() => void runSource(source), delayS * 1000).unref());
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

async function shutdown() {
  log("shutting down — clearing live traffic written by this process");
  await live.shutdown();
  matcher.close();
  server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
