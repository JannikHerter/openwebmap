// Polls all GBFS feeds once (or loads a saved snapshot) and prints per-feed status, totals,
// timing and memory.
//
//   node --expose-gc apps/transit/scripts/gbfs-snapshot.ts [--feeds feeds.json] [--save DIR]
//   node --expose-gc apps/transit/scripts/gbfs-snapshot.ts --load DIR
//   … [--query lat,lon[,radiusM]]
//
// Without --feeds the feed list is scripts/data/sharing-feeds.jsonl.
// --save DIR writes every fetched file plus manifest.json; --load DIR serves the store from
// such a snapshot (GbfsStore.fromSnapshot) — a frozen state to compare routing against MOTIS.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GbfsPoller, loadFeedList, validateFeedList } from "../src/gbfs/poller.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import type { FeedConfig, FeedStatus } from "../src/gbfs/types.ts";

const { values } = parseArgs({
  options: {
    feeds: { type: "string" },
    save: { type: "string" },
    load: { type: "string" },
    query: { type: "string" },
    concurrency: { type: "string", default: "4" },
  },
});

const concurrency = Number(values.concurrency);
if (!Number.isInteger(concurrency) || concurrency < 1) {
  console.error(`--concurrency: expected a positive integer, got ${values.concurrency}`);
  process.exit(2);
}

/** The region's systems; those that need a header are asked only when it is set, as in main.ts. */
function feedsOfRegion(): FeedConfig[] {
  const script = fileURLToPath(new URL("../../../scripts/data/sharing-feeds.py", import.meta.url));
  const json = execFileSync("python3", ["-I", script, "json"], { encoding: "utf8" });
  return validateFeedList(JSON.parse(json));
}

const gc = (globalThis as { gc?: () => void }).gc;
const heapMb = () => {
  gc?.();
  return process.memoryUsage().heapUsed / 2 ** 20;
};

const heap0 = heapMb();
const t0 = performance.now();
let store: GbfsStore;
let poller: GbfsPoller | undefined;
if (values.load) {
  store = await GbfsStore.fromSnapshot(values.load);
} else {
  const feeds = values.feeds ? await loadFeedList(values.feeds) : feedsOfRegion();
  store = new GbfsStore();
  poller = new GbfsPoller({
    feeds,
    store,
    userAgent: "OpenWebMap-transit",
    concurrency,
    ...(values.save && { saveDir: values.save }),
  });
  await poller.pollDue();
  await poller.saveManifest();
}
const seconds = (performance.now() - t0) / 1000;
const heap1 = heapMb();

const status: FeedStatus[] = store.status();
const pad = (s: string | number, n: number) => String(s).padEnd(n).slice(0, n);
for (const s of status) {
  console.log(
    `${pad(s.feedId, 30)} ${pad(s.systemName ?? "-", 28)} v=${pad(s.vehicles, 6)} s=${pad(s.stations, 6)} z=${pad(s.zones, 5)} ${pad(s.lastUpdate ?? "-", 24)} ${s.error ?? ""}`,
  );
}
const sum = (k: "vehicles" | "stations" | "zones") => status.reduce((a, s) => a + s[k], 0);
const failing = status.filter((s) => s.error);
const empty = status.filter((s) => s.vehicles + s.stations === 0);
console.log(
  `\n${status.length} feeds, ${failing.length} with errors, ${empty.length} without vehicles/stations; ` +
    `${sum("vehicles")} vehicles, ${sum("stations")} stations, ${sum("zones")} zones`,
);
console.log(
  `${values.load ? "loaded" : "polled"} in ${seconds.toFixed(1)} s; heap +${(heap1 - heap0).toFixed(1)} MB` +
    `${gc ? "" : " (run with --expose-gc for exact numbers)"}; rss ${(process.memoryUsage().rss / 2 ** 20).toFixed(0)} MB`,
);
if (values.save) console.log(`snapshot saved to ${values.save}`);

if (values.query) {
  const [lat, lon, r] = values.query.split(",").map(Number);
  if (lat === undefined || lon === undefined || Number.isNaN(lat) || Number.isNaN(lon)) {
    throw new Error("--query lat,lon[,radiusM]");
  }
  const radius = r ?? 4000;
  const b0 = performance.now();
  const near = await store.near([{ lat, lon, radiusM: radius }]);
  console.log(`\nsystems there built in ${(performance.now() - b0).toFixed(0)} ms`);
  near.pickupsNear(lat, lon, radius);
  const q0 = performance.now();
  const n = 100;
  let pickups = near.pickupsNear(lat, lon, radius);
  for (let i = 1; i < n; i++) pickups = near.pickupsNear(lat, lon, radius);
  const ms = (performance.now() - q0) / n;
  console.log(
    `pickupsNear(${lat}, ${lon}, ${radius}): ${pickups.length} pickups, ${ms.toFixed(3)} ms`,
  );
  for (const p of pickups.slice(0, 10)) {
    console.log(
      `  ${p.distanceM.toFixed(0).padStart(5)} m ${p.feedId} ${p.kind} ${p.formFactor} ${p.returnConstraint} ${p.stationName ?? ""}`,
    );
  }
}
await poller?.stop();
