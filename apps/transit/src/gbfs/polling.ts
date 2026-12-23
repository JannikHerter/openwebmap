import { Worker } from "node:worker_threads";
import type { PollJob, PollMessage } from "./poll-worker.ts";
import type { GbfsStore } from "./store.ts";

/** Before a poller that broke is started again. */
const RESTART_MS = 60_000;

/**
 * Polls the feeds into `store` until stopped, in a thread of its own: parsing and packing a
 * thousand systems every minute takes a good part of a core and makes a lot of garbage, which
 * would hold up the plans.
 */
export function pollInWorker({
  store,
  log,
  ...job
}: PollJob & { store: GbfsStore; log: (msg: string) => void }): { stop(): Promise<unknown> } {
  store.registerFeeds(job.feeds.map((f) => f.id));
  let worker: Worker;
  let restart: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    worker = new Worker(new URL("./poll-worker.ts", import.meta.url), {
      workerData: job,
      // parsed files are garbage at once: collect them early instead of letting them pile up
      resourceLimits: { maxYoungGenerationSizeMb: 16 },
    });
    worker.on("message", (m: PollMessage) => {
      if ("log" in m) log(m.log);
      else if ("update" in m) store.update(m.feedId, m.update);
      else store.setError(m.feedId, m.error);
    });
    worker.on("error", (e) => log(`[gbfs] poller failed: ${e}`));
    // (the store keeps what it has until the status is too old)
    worker.on("exit", () => {
      restart = setTimeout(start, RESTART_MS);
    });
  };
  start();
  return {
    stop: () => {
      worker.removeAllListeners("exit");
      clearTimeout(restart);
      return worker.terminate();
    },
  };
}
