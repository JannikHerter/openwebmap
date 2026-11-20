import { existsSync, statSync } from "node:fs";
import {
  congestionFromRatio,
  encodeTrafficSpeed,
  TrafficArchive,
} from "@openwebmap/valhalla-traffic";
import type { EdgeSpeed } from "./sources/types.ts";
import { WriterLock } from "./writer-lock.ts";

export interface LiveTrafficStatus {
  enabled: boolean;
  edgesWithTraffic: number;
  closedEdges: number;
  lastWriteAt?: string;
  /** Result of the reset when the archive was opened (leftovers of a previous writer). */
  lastReset?: { at: string; slotsCleared: number; bytesWritten: number };
  error?: string;
}

/**
 * Keeps Valhalla's traffic.tar in sync with the merged edge speeds of all sources.
 * Only changed slots are written; edges that disappeared are reset to "no live data".
 */
export class LiveTrafficWriter {
  private archive: TrafficArchive | undefined;
  /** Identity of the opened file, to notice when a graph rebuild replaces it. */
  private file: { ino: number; size: number } | undefined;
  private written = new Map<number, bigint>();
  private readonly tarPath: string;
  private readonly lock: WriterLock | undefined;
  readonly status: LiveTrafficStatus;

  constructor(tarPath: string) {
    this.tarPath = tarPath;
    this.status = { enabled: tarPath !== "", edgesWithTraffic: 0, closedEdges: 0 };
    this.lock = tarPath ? new WriterLock(`${tarPath}.lock`) : undefined;
  }

  /**
   * Call once at startup, before any feed is polled: takes the single-writer lock (throws
   * LockHeldError if another service owns the archive) and immediately resets whatever a
   * previous, possibly crashed, writer left in the archive. Doing this eagerly matters: if
   * no feed can be polled after a reboot (no network, Valhalla down), stale closures would
   * otherwise stay in the router indefinitely.
   */
  init(): void {
    if (!this.status.enabled) return;
    // No archive yet (fresh checkout, Valhalla still building): nothing to protect or reset.
    // The lock is taken on the first successful open() later.
    if (!existsSync(this.tarPath)) {
      this.status.error = `traffic archive not found at ${this.tarPath} (is Valhalla built?)`;
      return;
    }
    this.lock?.acquire(); // throws LockHeldError → caller exits
    this.open();
  }

  /** Refreshes the lock heartbeat. Call regularly (see WriterLock). */
  heartbeat(): void {
    this.lock?.heartbeat();
  }

  private open(): TrafficArchive | undefined {
    if (this.archive || !this.status.enabled) return this.archive;
    if (!existsSync(this.tarPath)) {
      this.status.error = `traffic archive not found at ${this.tarPath} (is Valhalla built?)`;
      return undefined;
    }
    try {
      // archive appeared after startup: take the single-writer lock now
      if (this.lock && !this.lock.isHeld) this.lock.acquire();
      const st = statSync(this.tarPath);
      this.archive = TrafficArchive.open(this.tarPath, "write");
      this.file = { ino: st.ino, size: st.size };
      // We don't know what a previous (possibly crashed) process left in the archive, so
      // start from a clean slate. Safe because of the single-writer lock.
      const reset = this.archive.clearAllTiles();
      this.status.lastReset = {
        at: new Date().toISOString(),
        slotsCleared: reset.slotsCleared,
        bytesWritten: reset.bytesWritten,
      };
      delete this.status.error;
      this.written.clear();
      return this.archive;
    } catch (err) {
      this.status.error = `cannot open traffic archive: ${(err as Error).message}`;
      return undefined;
    }
  }

  /**
   * True when the archive on disk is no longer the file we have open: a graph rebuild wrote
   * a new traffic.tar (new inode, or a different size for an in-place rewrite) or removed it.
   * Our edge ids and slots belong to the old graph then.
   */
  fileReplaced(): boolean {
    if (!this.archive || !this.file) return false;
    const st = statSync(this.tarPath, { throwIfNoEntry: false });
    return !st || st.ino !== this.file.ino || st.size !== this.file.size;
  }

  /**
   * Forgets the open archive and everything written into it (after a graph rebuild). The
   * next apply() reopens the file at the same path and resets it. Keeps the writer lock.
   */
  reopen(): void {
    this.archive?.close();
    this.archive = undefined;
    this.file = undefined;
    this.written.clear();
    this.status.edgesWithTraffic = 0;
    this.status.closedEdges = 0;
  }

  /** Writes the given speeds. Returns the number of slots changed. */
  apply(speeds: Map<number, EdgeSpeed>): number {
    const archive = this.open();
    if (!archive) return 0;

    const next = new Map<number, bigint>();
    let closed = 0;
    for (const [edgeId, s] of speeds) {
      const congestion =
        s.closed || !s.freeFlowKph ? undefined : congestionFromRatio(s.speedKph / s.freeFlowKph);
      const raw = encodeTrafficSpeed({
        speedKph: s.closed ? 0 : s.speedKph,
        ...(congestion !== undefined ? { congestion } : {}),
      });
      next.set(edgeId, raw);
      if (s.closed) closed++;
    }

    let changed = 0;
    const touched: number[] = [];
    for (const [edgeId, raw] of next) {
      if (this.written.get(edgeId) === raw) continue;
      if (archive.writeRaw(edgeId, raw)) {
        changed++;
        touched.push(edgeId);
      } else {
        next.delete(edgeId); // edge not in this graph (e.g. stale cache after a rebuild)
      }
    }
    for (const edgeId of this.written.keys()) {
      if (!next.has(edgeId) && archive.clear(edgeId)) {
        changed++;
        touched.push(edgeId);
      }
    }
    if (touched.length) archive.touch(touched);

    this.written = next;
    this.status.edgesWithTraffic = next.size;
    this.status.closedEdges = closed;
    this.status.lastWriteAt = new Date().toISOString();
    return changed;
  }

  /** Resets every edge this process ever wrote (e.g. on shutdown). */
  clearAll(): void {
    if (!this.archive) return;
    for (const edgeId of this.written.keys()) this.archive.clear(edgeId);
    this.written.clear();
  }

  close(): void {
    this.archive?.close();
    this.archive = undefined;
    this.file = undefined;
    this.lock?.release();
  }
}

/** Merges edge speeds of several sources: closures win, otherwise the slowest speed. */
export function mergeEdgeSpeeds(maps: Iterable<Map<number, EdgeSpeed>>): Map<number, EdgeSpeed> {
  const merged = new Map<number, EdgeSpeed>();
  for (const map of maps) {
    for (const [edgeId, speed] of map) {
      const current = merged.get(edgeId);
      if (!current) {
        merged.set(edgeId, speed);
      } else if (current.closed) {
        // keep the closure
      } else if (speed.closed || speed.speedKph < current.speedKph) {
        merged.set(edgeId, speed);
      }
    }
  }
  return merged;
}
