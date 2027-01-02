import type { LngLat } from "../lib/geo.ts";
import type { FromWorker, ToWorker } from "./driving.worker.ts";

/** Driving times worked out on this device (engine/crates/owm-route), from static files. */
export class DeviceDriving {
  /** Made at the first question, and anew at the next one after it failed (no connection). */
  private worker: Worker | undefined;
  private readonly current: string;
  private readonly waiting = new Map<number, (answer: FromWorker) => void>();
  private last = 0;

  /** The URL that says which release of the files is in service (`/data/current.json`). */
  constructor(current: string) {
    this.current = current;
  }

  private start() {
    const worker = new Worker(new URL("./driving.worker.ts", import.meta.url), {
      type: "module",
      name: this.current,
    });
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    };
    worker.onerror = () => {
      worker.terminate();
      this.worker = undefined;
      for (const [id, answer] of this.waiting) answer({ id, error: "The worker failed" });
      this.waiting.clear();
    };
    return worker;
  }

  /** Seconds by car to at most 100 places (`MOST` in the engine's ask.rs), null where no road leads. */
  times(from: LngLat, to: LngLat[], signal: AbortSignal): Promise<(number | null)[]> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const id = ++this.last;
      const abort = () => {
        this.waiting.delete(id);
        this.send({ id });
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      this.waiting.set(id, (answer) => {
        signal.removeEventListener("abort", abort);
        if ("error" in answer) reject(new Error(answer.error));
        else resolve(answer.times);
      });
      this.send({ id, from, to });
    });
  }

  private send(message: ToWorker) {
    this.worker ??= this.start();
    this.worker.postMessage(message);
  }
}
