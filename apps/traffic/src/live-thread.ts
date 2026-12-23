import { Worker } from "node:worker_threads";
import { packSpeeds } from "./edge-speeds.ts";
import type { LiveTrafficStatus } from "./live-traffic.ts";
import type { LiveReply, LiveRequest, LiveWorkerData } from "./live-worker.ts";
import type { EdgeSpeed } from "./sources/types.ts";

type RequestBody = LiveRequest extends infer R
  ? R extends LiveRequest
    ? Omit<R, "id">
    : never
  : never;

/**
 * Live traffic for the router, written by a thread of its own (`live-worker.ts`), so that
 * requests are answered while it works: resetting the archive, looking up the shortcuts over
 * 130,000 edges after a start (4 to 10 s) and every write take as long as the feeds and the
 * graph are big. The thread also holds the sources' speeds; here only `status` is kept.
 *
 * Without an archive path (`TRAFFIC_TAR=off`) there is no thread and every call does nothing.
 */
export class LiveTrafficThread {
  /** As of the last answer of the thread. */
  status: LiveTrafficStatus;
  private readonly worker: Worker | undefined;
  private readonly pending = new Map<number, (reply: LiveReply) => void>();
  private lastId = 0;
  private writing: Promise<void> | undefined;
  private writeAgain = false;
  private ending: Promise<void> | undefined;

  /**
   * @param onFailure  the thread died: nobody keeps the router's live traffic up to date (or
   *                   the lock) any more, so the process should end and be started again
   */
  constructor(data: LiveWorkerData, onFailure: (err: Error) => void) {
    this.status = {
      enabled: data.tarPath !== "",
      edgesWithTraffic: 0,
      closedEdges: 0,
      shortcutsWithTraffic: 0,
      closedShortcuts: 0,
    };
    if (!this.status.enabled) return;
    this.worker = new Worker(new URL("./live-worker.ts", import.meta.url), {
      workerData: data,
      // the heap is small (the tables are typed arrays, outside it), and collecting it often
      // frees replaced tables sooner
      resourceLimits: { maxYoungGenerationSizeMb: 8 },
    });
    this.worker.on("message", (reply: LiveReply) => {
      this.status = reply.status;
      this.pending.get(reply.id)?.(reply);
      this.pending.delete(reply.id);
    });
    this.worker.on("error", onFailure);
  }

  private ask(body: RequestBody, transfer: ArrayBuffer[] = []): Promise<LiveReply | undefined> {
    const worker = this.worker;
    // nothing after `shutdown`: the thread would open the archive again and write into it
    if (!worker || this.ending) return Promise.resolve(undefined);
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      worker.postMessage({ id, ...body } as LiveRequest, transfer);
    });
  }

  /**
   * Call once at startup, before any feed is polled: takes the single-writer lock (throws if
   * another service owns the archive) and resets what a previous, possibly
   * crashed, writer left in it.
   */
  async init(): Promise<void> {
    const reply = await this.ask({ do: "init" });
    if (reply?.lockHeld) throw new Error(reply.lockHeld);
  }

  /** The speeds of a source's new snapshot; they reach the router with the next `write`. */
  set(source: string, speeds: ReadonlyMap<number, EdgeSpeed>): void {
    if (!this.worker) return;
    const packed = packSpeeds(speeds);
    void this.ask({ do: "set", source, speeds: packed }, [
      packed.ids.buffer as ArrayBuffer,
      packed.speedKph.buffer as ArrayBuffer,
      packed.freeFlowKph.buffer as ArrayBuffer,
      packed.closed.buffer as ArrayBuffer,
    ]);
  }

  /** A source has no current data any more. */
  drop(source: string): void {
    void this.ask({ do: "drop", source });
  }

  /**
   * Writes the merged speeds of all sources into the archive and calls `onWritten` for each
   * write. Asked again while a write is under way: one more follows, with the speeds of then.
   */
  write(onWritten: (written: { edges: number; changed: number }) => void): Promise<void> {
    if (this.writing) {
      this.writeAgain = true;
      return this.writing;
    }
    this.writing = (async () => {
      do {
        this.writeAgain = false;
        const reply = await this.ask({ do: "write" });
        if (reply?.written) onWritten(reply.written);
      } while (this.writeAgain);
      this.writing = undefined;
    })();
    return this.writing;
  }

  /** Whether the archive on disk is another file than the open one (a graph rebuild). */
  async fileReplaced(): Promise<boolean> {
    return (await this.ask({ do: "fileReplaced" }))?.replaced ?? false;
  }

  /** After a graph rebuild: forgets the archive and every source's speeds (old edge ids). */
  async reopen(): Promise<void> {
    await this.ask({ do: "reopen" });
  }

  /** Clears what was written, closes the archive, gives the lock back and ends the thread. */
  shutdown(): Promise<void> {
    // once: the thread answers nothing after it
    this.ending ??= this.ask({ do: "shutdown" }).then(() => {});
    return this.ending;
  }
}
