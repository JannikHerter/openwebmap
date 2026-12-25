// The thread pollInWorker() (polling.ts) starts: a GbfsPoller whose store is in the main thread.

import { parentPort, workerData } from "node:worker_threads";
import type { FeedUpdate } from "./packed.ts";
import { type FeedMemory, GbfsPoller } from "./poller.ts";
import type { FeedConfig } from "./types.ts";

export interface PollJob {
  feeds: FeedConfig[];
  userAgent: string;
  /** The poller's options of that name. */
  idleIntervalS?: number;
  hotS?: number;
}

export interface WorkerData extends PollJob {
  memory: Map<string, FeedMemory>;
  /** One number: which feed (its place in the list, from 1) is being parsed, 0 for none. */
  parsing: Int32Array<SharedArrayBuffer>;
}

/** From the main thread: somebody plans near these feeds. */
export interface Wanted {
  feedIds: string[];
  /** For the answer. */
  ask: number;
}

export type PollMessage =
  | { feedId: string; update: FeedUpdate }
  | { feedId: string; error: string | undefined }
  /** The live files of the feeds in that Wanted are up to date. */
  | { ready: number }
  /** For the next poller, should this one end. */
  | { feedId: string; memory: FeedMemory }
  | { log: string };

const port = parentPort;
if (!port) throw new Error("the GBFS poller needs a worker port");
const post = (m: PollMessage, bytes: ArrayBuffer[] = []) => port.postMessage(m, bytes);

/** Files that hardly change (where the stations are, vehicle types, zones): once an hour. */
const STATIC_INTERVAL_S = 3600;
/** nextbike and Donkey have a hundred systems on one server each: not all at the same moment. */
const HOST_GAP_MS = 200;

const { parsing, ...job } = workerData as WorkerData;
const place = new Map(job.feeds.map((f, i) => [f.id, i + 1]));
const poller = new GbfsPoller({
  ...job,
  staticIntervalS: STATIC_INTERVAL_S,
  hostGapMs: HOST_GAP_MS,
  // (shared memory: a thread that runs out of memory can't send anything any more)
  parsing: (feedId) => {
    parsing[0] = feedId === undefined ? 0 : (place.get(feedId) ?? 0);
  },
  remember: (feedId, memory) => post({ feedId, memory }),
  log: (log) => post({ log }),
  store: {
    registerFeeds: () => {},
    // the packed files move over, they aren't copied
    update: (feedId, update) =>
      post(
        { feedId, update },
        Object.values(update.parts).flatMap((p) => p?.chunks.map((c) => c.bytes.buffer) ?? []),
      ),
    setError: (feedId, error) => post({ feedId, error }),
  },
});
port.on("message", async ({ feedIds, ask }: Wanted) => {
  await poller.want(feedIds);
  post({ ready: ask });
});
poller.start();
// the poller's timer alone doesn't keep the thread alive
port.ref();
