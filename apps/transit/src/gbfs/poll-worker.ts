// The thread pollInWorker() (polling.ts) starts: a GbfsPoller whose store is in the main thread.

import { parentPort, workerData } from "node:worker_threads";
import type { FeedUpdate } from "./packed.ts";
import { GbfsPoller } from "./poller.ts";
import type { FeedConfig } from "./types.ts";

export interface PollJob {
  feeds: FeedConfig[];
  userAgent: string;
}

export type PollMessage =
  | { feedId: string; update: FeedUpdate }
  | { feedId: string; error: string | undefined }
  | { log: string };

const port = parentPort;
if (!port) throw new Error("the GBFS poller needs a worker port");
const post = (m: PollMessage, bytes: ArrayBuffer[] = []) => port.postMessage(m, bytes);
const { feeds, userAgent } = workerData as PollJob;

new GbfsPoller({
  feeds,
  userAgent,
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
}).start();
// the poller's timer alone doesn't keep the thread alive
port.ref();
