import { statSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { describeError } from "@openwebmap/shared/errors";
import { config } from "./config.ts";
import { waitForSlowHosts } from "./connect.ts";
import { enabledSources } from "./enabled.ts";
import { LiveTrafficThread } from "./live-thread.ts";
import { Matcher } from "./matcher.ts";
import { createApp } from "./server.ts";
import { createSources } from "./sources/all.ts";
import type { SourceContext, TrafficSource } from "./sources/types.ts";
import { TrafficState } from "./state.ts";
import { ValhallaClient } from "./valhalla.ts";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

waitForSlowHosts();

const enabled = enabledSources(createSources(), config.sources, config.countries);

const valhalla = new ValhallaClient(config.valhallaUrl, config.userAgent);
const live = new LiveTrafficThread(
  {
    tarPath: config.trafficTar,
    tilesPath: config.valhallaTiles,
    // Timed notices are display only and never contribute edges.
    sources: enabled.filter((s) => !s.timedNotices).map((s) => s.info.id),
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
const ctx: SourceContext = {
  userAgent: config.userAgent,
  stateDir: config.stateDir,
  matcher,
  log,
  now: Date.now,
};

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
let graphKnown = false;

async function graphBuild(): Promise<string | undefined> {
  const { tileset_last_modified: build } = await valhalla.status();
  if (!build) return undefined;
  // Valhalla identifies its graph by the extract's mtime in seconds. During a swap
  // the service may still be answering with the previous build.
  if (config.valhallaTiles) {
    const tiles = statSync(config.valhallaTiles, { throwIfNoEntry: false });
    if (tiles && Math.floor(tiles.mtimeMs / 1000) !== build) return undefined;
  }
  return String(build);
}

async function checkGraph(): Promise<void> {
  // first: it waits for a write under way, and a swap during that must not be seen together
  // with the old build's answer
  const replaced = await live.fileReplaced();
  let build: string | undefined;
  try {
    build = await graphBuild();
  } catch {
    // A status request alone can fail. Don't drop current closures on a network hiccup.
    if (!replaced) return;
  }
  if (build === undefined) {
    if (!graphKnown && !replaced) return;
    // Drop old ids even when the new graph isn't ready to match against yet.
    matcher.setGraphVersion(`pending-${Date.now()}`);
    log("routing graph not verified — suspending live writes");
  } else {
    if (!matcher.setGraphVersion(build, replaced) && !replaced) return;
    log(`routing graph changed (build ${build}) — match cache cleared, live traffic reset`);
  }
  graphKnown = build !== undefined;
  graphGeneration++;
  await live.reopen();
  if (graphKnown) for (const source of enabled) repoll(source);
}

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();

/** Polls a source now instead of at its next scheduled time (unless a poll is running). */
function repoll(source: TrafficSource) {
  if (running.has(source.info.id)) return;
  clearTimeout(timers.get(source.info.id));
  void runSource(source);
}

async function runSource(source: TrafficSource, retryS = 3600) {
  running.add(source.info.id);
  const started = Date.now();
  const generation = graphGeneration;
  state.markAttempt(source.info.id, started);
  let delayS = source.info.pollIntervalS;
  let nextRetryS: number | undefined;
  try {
    const snapshot = await source.poll(ctx);
    // matched against a graph that was replaced meanwhile: keep the events, not the edges
    if (generation !== graphGeneration) {
      snapshot.edgeSpeeds = new Map();
      delayS = 5;
    }
    state.update(source.info.id, snapshot, Date.now());
    if (graphKnown && generation === graphGeneration && !source.timedNotices)
      live.set(source.info.id, snapshot.edgeSpeeds);
    log(
      `${source.info.id}: ${snapshot.itemCount} items, ${snapshot.matchedCount} matched, ` +
        `${snapshot.edgeSpeeds.size} edges in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    scheduleLiveWrite();
  } catch (err) {
    // A transient failure at startup would hide a daily bulletin for a whole day.
    // Retry after an hour, then back off to the normal interval.
    if (source.timedNotices && source.info.pollIntervalS > 3600) {
      delayS = Math.min(retryS, source.info.pollIntervalS);
      nextRetryS = delayS * 2;
    }
    state.markError(source.info.id, err);
    log(`${source.info.id}: poll failed: ${describeError(err)}`);
  } finally {
    running.delete(source.info.id);
    timers.set(
      source.info.id,
      setTimeout(() => void runSource(source, nextRetryS), delayS * 1000).unref(),
    );
  }
}

async function waitForValhalla() {
  for (let attempt = 0; ; attempt++) {
    try {
      const build = await graphBuild();
      if (build === undefined) throw new Error("no matching graph version");
      graphKnown = true;
      if (matcher.setGraphVersion(build))
        log(`routing graph changed (build ${build}) — match cache cleared`);
      return;
    } catch (err) {
      if (attempt === 0)
        log(`waiting for Valhalla at ${config.valhallaUrl}: ${describeError(err)}`);
      if (attempt >= 30) {
        // Never consult a previous run's matches without identifying the graph.
        matcher.setGraphVersion(`pending-${Date.now()}`);
        log("graph not verified — starting anyway (no live writes until verified)");
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const app = createApp({ state, live, matcher, graphKnown: () => graphKnown });
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) =>
  log(`traffic service listening on http://${info.address}:${info.port}`),
);

await waitForValhalla();
for (const source of enabled) void runSource(source);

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

async function shutdown() {
  log("shutting down — clearing live traffic written by this process");
  server.close();
  await live.shutdown();
  matcher.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
