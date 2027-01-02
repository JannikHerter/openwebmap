import { Worker } from "node:worker_threads";
import { DROP_EVERY_S } from "./packed.ts";
import type { PollJob, PollMessage, Wanted, WorkerData } from "./poll-worker.ts";
import { type FeedMemory, leftOut } from "./poller.ts";
import type { GbfsStore } from "./store.ts";

/** Before a poller that broke is started again. */
const RESTART_MS = 60_000;
/** Feeds without a plan near them are looked at this often: to know where they are. */
export const IDLE_INTERVAL_S = 6 * 3600;
/** After a plan near a feed it is polled this long. */
const HOT_S = 20 * 60;
/** A feed whose file ended the poller is left out this long. */
const LEFT_OUT_S = 6 * 3600;

/**
 * Polls the feeds into `store` until stopped, in a thread of its own: parsing and packing a
 * thousand systems every minute takes a good part of a core and makes a lot of garbage, which
 * would hold up the plans. Feeds are polled while somebody plans near them, the others a few
 * times a day (poller.ts, want()). Here it only deletes what got too old, also while no poller runs.
 *
 * A poller that ends (a feed can send a file that takes all its memory) is started again, and goes
 * on where the last one was: no publisher is asked sooner than it would have been.
 */
export function pollInWorker({
  store,
  log,
  ...job
}: PollJob & { store: GbfsStore; log: (msg: string) => void }): { stop(): Promise<unknown> } {
  store.registerFeeds(job.feeds.map((f) => f.id));
  const memory = new Map<string, FeedMemory>();
  const parsing = new Int32Array(new SharedArrayBuffer(4));
  const workerData: WorkerData & { hotS: number } = {
    idleIntervalS: IDLE_INTERVAL_S,
    hotS: HOT_S,
    ...job,
    memory,
    parsing,
  };
  /** Until when a plan wants each feed, for the next poller (ms). */
  const hotUntil = new Map<string, number>();
  let running = false;
  const asked = new Map<number, () => void>();
  let asks = 0;
  store.pollOnDemand(
    (feedIds) =>
      new Promise((resolve) => {
        for (const id of feedIds) hotUntil.set(id, Date.now() + workerData.hotS * 1000);
        // (the next one starts with them)
        if (!running) return resolve();
        const ask = asks++;
        asked.set(ask, resolve);
        worker.postMessage({ feedIds, ask } satisfies Wanted);
      }),
    workerData.hotS,
  );
  let worker: Worker;
  let restart: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    for (const [id, m] of memory) memory.set(id, { ...m, hotUntil: hotUntil.get(id) ?? 0 });
    running = true;
    worker = new Worker(new URL("./poll-worker.ts", import.meta.url), {
      workerData,
      // Parsed files are garbage at once: collect them early instead of letting them pile up.
      // The poller lives with 20 MB of old ones. With a limit of its own, code that needs too much ends
      // this thread and not the service. (Not JSON.parse: V8 can't stop it halfway and ends the whole
      // process. The poller's `maxBytes` is what keeps a file from that.)
      resourceLimits: { maxYoungGenerationSizeMb: 16, maxOldGenerationSizeMb: 128 },
    });
    worker.on("message", (m: PollMessage) => {
      if ("log" in m) log(m.log);
      else if ("ready" in m) {
        asked.get(m.ready)?.();
        asked.delete(m.ready);
      } else if ("memory" in m) memory.set(m.feedId, m.memory);
      else if ("update" in m) store.update(m.feedId, m.update);
      else store.setError(m.feedId, m.error);
    });
    worker.on("error", (e) => log(`[gbfs] poller failed: ${e}`));
    // (the store keeps what it has until it is too old)
    worker.on("exit", () => {
      running = false;
      const broken = job.feeds[(parsing[0] ?? 0) - 1];
      parsing[0] = 0;
      if (broken) {
        const until = Date.now() + LEFT_OUT_S * 1000;
        memory.set(broken.id, leftOut(broken, memory.get(broken.id), until));
        const error = `the poller ended while reading it: left out until ${new Date(until).toISOString()}`;
        store.setError(broken.id, error);
        log(`[gbfs] ${broken.id}: ${error}`);
      }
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
