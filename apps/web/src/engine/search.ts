import type { FromWorker, ToWorker } from "./search.worker.ts";

/** The search on this device (engine/crates/owm-search): the geocoder's answers from static files. */
export class DeviceSearch {
  private readonly worker: Worker;
  private readonly waiting = new Map<number, (answer: FromWorker) => void>();
  private last = 0;
  private broken = false;

  /** `manifest`: the URL that says where the files are. */
  constructor(manifest: string) {
    this.worker = new Worker(new URL("./search.worker.ts", import.meta.url), {
      type: "module",
      name: manifest,
    });
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    };
    this.worker.onerror = () => {
      this.broken = true;
      for (const [id, answer] of this.waiting) answer({ id, error: "The search's worker failed" });
      this.waiting.clear();
    };
  }

  /**
   * Answers a request as the geocoder would ("/api?q=…", "/reverse?…"). Rejects when the files can't
   * be loaded, and as `fetch` does when the signal aborts: what is loading for it goes on, the next
   * letter needs most of it.
   */
  ask(request: string, signal?: AbortSignal): Promise<Response> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      if (this.broken) return reject(new Error("The search's worker failed"));
      const id = ++this.last;
      const abort = () => {
        this.waiting.delete(id);
        this.send({ id, cancel: true });
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.waiting.set(id, (answer) => {
        signal?.removeEventListener("abort", abort);
        if ("error" in answer) reject(new Error(answer.error));
        else resolve(new Response(answer.body, { status: answer.status }));
      });
      this.send({ id, request });
    });
  }

  private send(message: ToWorker) {
    this.worker.postMessage(message);
  }
}
