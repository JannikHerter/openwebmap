import { Worker } from "node:worker_threads";
import { DROP_EVERY_S } from "./packed.ts";
import type { PollJob, PollMessage, Wanted } from "./poll-worker.ts";
import type { GbfsStore } from "./store.ts";

/** Before a poller that broke is started again. */
const RESTART_MS = 60_000;
/** Feeds without a plan near them are looked at this often: to know where they are. */
export const IDLE_INTERVAL_S = 6 * 3600;
/** After a plan near a feed it is polled this long. */
const HOT_S = 20 * 60;

/**
 * Polls the feeds into `store` until stopped, in a thread of its own: parsing and packing a
 * thousand systems every minute takes a good part of a core and makes a lot of garbage, which
 * would hold up the plans. Feeds are polled while somebody plans near them, the others a few
 * times a day (poller.ts, want()). Here it only deletes what got too old, also while no poller runs.
 */
export function pollInWorker({
  store,
  log,
  ...job
}: PollJob & { store: GbfsStore; log: (msg: string) => void }): { stop(): Promise<unknown> } {
  store.registerFeeds(job.feeds.map((f) => f.id));
  const workerData = { idleIntervalS: IDLE_INTERVAL_S, hotS: HOT_S, ...job };
  const asked = new Map<number, () => void>();
  let asks = 0;
  store.pollOnDemand(
    (feedIds) =>
      new Promise((resolve) => {
        const ask = asks++;
        asked.set(ask, resolve);
        worker.postMessage({ feedIds, ask } satisfies Wanted);
      }),
    workerData.hotS,
  );
  let worker: Worker;
  let restart: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    worker = new Worker(new URL("./poll-worker.ts", import.meta.url), {
      workerData,
      // parsed files are garbage at once: collect them early instead of letting them pile up
      resourceLimits: { maxYoungGenerationSizeMb: 16 },
    });
    worker.on("message", (m: PollMessage) => {
      if ("log" in m) log(m.log);
      else if ("ready" in m) {
        asked.get(m.ready)?.();
        asked.delete(m.ready);
      } else if ("update" in m) store.update(m.feedId, m.update);
      else store.setError(m.feedId, m.error);
    });
    worker.on("error", (e) => log(`[gbfs] poller failed: ${e}`));
    // (the store keeps what it has until it is too old)
    worker.on("exit", () => {
      for (const go of asked.values()) go();
      asked.clear();
      restart = setTimeout(start, RESTART_MS);
    });
  };
  start();
  const drop = setInterval(() => store.dropOld(), DROP_EVERY_S * 1000);
  drop.unref();
  return {
    stop: () => {
      clearInterval(drop);
      worker.removeAllListeners("exit");
      clearTimeout(restart);
      return worker.terminate();
    },
  };
}
