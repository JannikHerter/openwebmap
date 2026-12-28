// Matching thousands of trips (DELFI alone has over 100,000 calls) mustn't hold
// up the routes, departures or other realtime feeds the service is answering.
import {
  MessageChannel,
  type MessagePort,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { prepareRt, type RtFeed } from "./realtime.ts";
import { loadRtIndex } from "./rt-calls.ts";

type Job = { cfg: RtFeed; raw: Uint8Array; now: number; reply: MessagePort };
type Result = ReturnType<typeof prepareRt>;

if (parentPort) {
  const index = loadRtIndex(workerData);
  parentPort.on("message", ({ cfg, raw, now, reply }: Job) => {
    try {
      reply.postMessage(prepareRt(cfg, raw, now, index));
    } catch (e) {
      reply.postMessage(e);
    } finally {
      reply.close();
    }
  });
}

/** One worker, with the read-only index of the running import. If it dies,
 * outstanding replies close and the next poll starts a new one. */
export function prepareInWorker(path: string) {
  let worker: Worker | undefined;
  return (cfg: RtFeed, raw: Uint8Array, now: number) =>
    new Promise<Result>((resolve, reject) => {
      if (!worker) {
        worker = new Worker(new URL("./rt-worker.ts", import.meta.url), {
          workerData: path,
          resourceLimits: { maxYoungGenerationSizeMb: 16, maxOldGenerationSizeMb: 128 },
        });
        worker.on("error", (e) => console.error("GTFS-RT worker:", e));
        worker.on("exit", () => {
          worker = undefined;
        });
        worker.unref();
      }
      const { port1, port2 } = new MessageChannel();
      port1.once("message", (result: Result | Error) =>
        result instanceof Error ? reject(result) : resolve(result),
      );
      port1.once("close", () => reject(new Error("GTFS-RT worker stopped")));
      worker.postMessage({ cfg, raw, now, reply: port2 } satisfies Job, [port2]);
    });
}
