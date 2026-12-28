import type { LngLat } from "../lib/geo.ts";
import type { FromWorker, ToWorker } from "./driving.worker.ts";

/** The most places of one question. */
export const MOST = 100;

/** Driving times worked out on this device (engine/crates/owm-route), from static files. */
export class DeviceDriving {
  private readonly worker: Worker;
  private readonly waiting = new Map<number, (answer: FromWorker) => void>();
  private last = 0;
  private broken = false;

  /** `manifest`: the URL that says where the files are. */
  constructor(manifest: string) {
    this.worker = new Worker(new URL("./driving.worker.ts", import.meta.url), {
      type: "module",
      name: manifest,
    });
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    };
    this.worker.onerror = () => {
      this.broken = true;
      for (const [id, answer] of this.waiting) answer({ id, error: "The worker failed" });
      this.waiting.clear();
    };
  }

  /** Seconds by car to at most `MOST` places, null where no road leads. */
  times(from: LngLat, to: LngLat[], signal: AbortSignal): Promise<(number | null)[]> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      if (this.broken) return reject(new Error("The worker failed"));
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
    this.worker.postMessage(message);
  }
}
