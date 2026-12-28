import { existsSync, statSync } from "node:fs";
import {
  congestionFromRatio,
  encodeTrafficSpeed,
  MAX_CONGESTION,
  MAX_SPEED_KPH,
  ShortcutIndex,
  type ShortcutIndexStats,
  TrafficArchive,
  tileKeyOf,
} from "@openwebmap/valhalla-traffic";
import type { SpeedTable } from "./edge-speeds.ts";
import { WriterLock } from "./writer-lock.ts";

export interface LiveTrafficStatus {
  enabled: boolean;
  edgesWithTraffic: number;
  closedEdges: number;
  /** Shortcut edges written along (closed or slowed with their regular edges). */
  shortcutsWithTraffic: number;
  closedShortcuts: number;
  /** The shortcut index of the current graph, or why there is none. */
  shortcutIndex?: ShortcutIndexStats;
  shortcutIndexError?: string;
  lastWriteAt?: string;
  /** Sources without a snapshot in the last completed write. Absent until a usable write. */
  missingSources?: string[];
  /** Result of the reset when the archive was opened (leftovers of a previous writer). */
  lastReset?: {
    at: string;
    slotsCleared: number;
    bytesWritten: number;
    /** Tiles read (they may have held speeds) and skipped (clean), and how long it took. */
    tilesScanned: number;
    tilesSkipped: number;
    ms: number;
  };
  error?: string;
}

/**
 * Keeps Valhalla's traffic.tar in sync with the merged edge speeds of all sources.
 * Only changed slots are written; edges that disappeared are reset to "no live data".
 *
 * Shortcut edges get live data too, derived from their regular edges (`ShortcutIndex`):
 * bidirectional A* and the matrix route over shortcuts and read only the shortcut's own slot,
 * so without this they drive through closures (routes over `max_timedep_distance`).
 *
 * Every step works on the whole set of live edges at once and blocks until it is done, a few
 * seconds the first time (shortcut lookups). The service runs it in a thread of its own
 * (`LiveTrafficThread`).
 */
export class LiveTrafficWriter {
  private archive: TrafficArchive | undefined;
  /** Identity of the opened file, to notice when a graph rebuild replaces it. */
  private file: { ino: number; size: number } | undefined;
  /** What this process wrote into the archive, by edge (see `EdgeValues`). */
  private written = EdgeValues.empty;
  private readonly tarPath: string;
  /** Valhalla's tile extract, for the shortcut index ("" = no shortcuts). */
  private readonly tilesPath: string;
  private shortcuts: ShortcutIndex | undefined;
  private mismatched = false;
  /** The tile extract as it was when the index was last built or tried (see `extractId`). */
  private shortcutsFrom: string | undefined;
  /**
   * `written` holds every speed this process has in the archive (false while a write is under
   * way, and for good if one failed): then clearAll() may mark the archive clean.
   */
  private exact = true;
  private readonly lock: WriterLock | undefined;
  readonly status: LiveTrafficStatus;

  constructor(tarPath: string, tilesPath = "") {
    this.tarPath = tarPath;
    this.tilesPath = tilesPath;
    this.status = {
      enabled: tarPath !== "",
      edgesWithTraffic: 0,
      closedEdges: 0,
      shortcutsWithTraffic: 0,
      closedShortcuts: 0,
    };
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
      const t0 = performance.now();
      this.archive = TrafficArchive.open(this.tarPath, "write");
      this.file = { ino: st.ino, size: st.size };
      // We don't know what a previous (possibly crashed) process left in the archive, so
      // start from a clean slate (reading only the tiles that may hold speeds). Safe because
      // of the single-writer lock.
      const reset = this.archive.clearAllTiles();
      this.status.lastReset = {
        at: new Date().toISOString(),
        slotsCleared: reset.slotsCleared,
        bytesWritten: reset.bytesWritten,
        tilesScanned: reset.tilesScanned,
        tilesSkipped: reset.tilesSkipped,
        ms: Math.round(performance.now() - t0),
      };
      delete this.status.error;
      this.written = EdgeValues.empty;
      this.exact = true;
      this.loadShortcuts(this.archive);
      return this.archive;
    } catch (err) {
      this.status.error = `cannot open traffic archive: ${(err as Error).message}`;
      return undefined;
    }
  }

  /**
   * Opens the shortcut index of the graph that belongs to the archive just opened. Without
   * it only regular edges get live data.
   *
   * Opening reads the tar's headers and the level 0/1 tile headers (~1 s for DE+NL+BE+LU);
   * the shortcuts over an edge are looked up when it first has live data (`ShortcutIndex`).
   */
  private loadShortcuts(archive: TrafficArchive): void {
    this.shortcuts?.close();
    this.shortcuts = undefined;
    delete this.status.shortcutIndex;
    delete this.status.shortcutIndexError;
    if (!this.tilesPath) return;
    this.mismatched = false;
    this.shortcutsFrom = this.extractId();
    if (this.shortcutsFrom === "") {
      this.status.shortcutIndexError = `tile extract not found at ${this.tilesPath}`;
      return;
    }
    try {
      const index = ShortcutIndex.fromTar(this.tilesPath);
      // Both files come from one graph build and are swapped together (swap-staged.sh moves
      // the directory). A sanity check against a mismatched pair, which would write live data
      // onto the wrong edges: two builds almost never agree on every tile's edge count.
      for (const { tileKey, edgeCount } of index.tiles()) {
        const inArchive = archive.tileFor(tileKey)?.edgeCount;
        if (inArchive !== edgeCount) {
          this.mismatched = true;
          this.status.shortcutIndexError = `tile extract and traffic archive are from different graph builds (tile ${tileKey}: ${edgeCount} edges, ${inArchive ?? "none"} in the archive)`;
          index.close();
          return;
        }
      }
      this.shortcuts = index;
      this.status.shortcutIndex = index.stats;
    } catch (err) {
      this.status.shortcutIndexError = `cannot index shortcuts: ${(err as Error).message}`;
    }
  }

  /** Identity of the tile extract on disk ("" if there is none, or it can't be looked at). */
  private extractId(): string {
    try {
      const st = statSync(this.tilesPath, { throwIfNoEntry: false });
      return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : "";
    } catch {
      return "";
    }
  }

  /**
   * True when the archive on disk is no longer the file we have open: a graph rebuild wrote
   * a new traffic.tar (new inode, or a different size for an in-place rewrite) or removed it.
   * Our edge ids and slots belong to the old graph then.
   */
  fileReplaced(): boolean {
    if (!this.archive || !this.file) return false;
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(this.tarPath, { throwIfNoEntry: false });
    } catch {
      return true; // can't be looked at any more: not the file we opened
    }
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
    this.written = EdgeValues.empty;
    this.shortcuts?.close();
    this.shortcuts = undefined;
    this.shortcutsFrom = undefined;
    this.resetCounts();
  }

  private resetCounts(): void {
    delete this.status.lastWriteAt;
    delete this.status.missingSources;
    this.status.edgesWithTraffic = 0;
    this.status.closedEdges = 0;
    this.status.shortcutsWithTraffic = 0;
    this.status.closedShortcuts = 0;
  }

  /** Writes the given speeds (of regular edges, ids ascending). Returns the slots changed. */
  apply(speeds: SpeedTable): number {
    const archive = this.open();
    if (!archive) return 0;
    // the extract appeared or was replaced while the archive stayed (it was missing at
    // startup, or was replaced by hand): index it again. Not when the archive was replaced
    // too (a graph swap): checkGraph reopens it soon and indexes the pair then.
    if (this.tilesPath && this.extractId() !== this.shortcutsFrom && !this.fileReplaced())
      this.loadShortcuts(archive);

    // A known mismatch makes even regular edge ids unsafe to use.
    if (this.mismatched) {
      if (this.written.size) this.clearAll();
      return 0;
    }

    // Both lists are in order of edge ids: walk them side by side, and what is written.
    // A direct measurement wins even for a shortcut's id.
    const { ids: direct } = speeds;
    const shortcuts = this.shortcuts?.shortcutSpeeds(speeds);
    const over = shortcuts?.ids ?? new Float64Array(0);
    const ids = new Float64Array(direct.length + over.length);
    const values = new Uint16Array(ids.length);
    /** 1 = differs from what is in the archive */
    const write = new Uint8Array(ids.length);
    // One representative edge (id 0) per tile is enough for its header.
    const pendingTiles = new Set<number>();
    const previousValue = this.written.ascendingLookup();
    let n = 0;
    for (let i = 0, j = 0; i < direct.length || j < over.length; n++) {
      const x = i < direct.length ? (direct[i] as number) : Number.POSITIVE_INFINITY;
      const y = j < over.length ? (over[j] as number) : Number.POSITIVE_INFINITY;
      const edgeId = Math.min(x, y);
      ids[n] = edgeId;
      values[n] =
        x <= y
          ? slotValue(speeds.speedKph[i] as number, speeds.freeFlowKph[i])
          : slotValue(shortcuts?.speedKph[j] as number);
      if (x <= y) i++;
      if (y <= x) j++;
      if (previousValue(edgeId) !== values[n]) {
        write[n] = 1;
        pendingTiles.add(tileKeyOf(edgeId));
      }
    }

    // the tiles that get a speed for the first time are marked before it is written (see
    // TrafficArchive.markDirty)
    this.exact = false;
    archive.markDirty(pendingTiles);

    let changed = 0;
    const touched = new Set<number>();
    let kept = 0;
    // counted over the edges in the archive
    const count = { edges: 0, closedEdges: 0, shortcuts: 0, closedShortcuts: 0 };
    for (let k = 0, i = 0; k < n; k++) {
      const edgeId = ids[k] as number;
      const value = values[k] as number;
      while (i < direct.length && (direct[i] as number) < edgeId) i++;
      if (write[k]) {
        if (archive.writeRaw(edgeId, slotOf(value))) {
          changed++;
          touched.add(tileKeyOf(edgeId));
        } else continue; // edge not in this graph (e.g. stale cache after a rebuild)
      }
      ids[kept] = edgeId;
      values[kept] = value;
      kept++;
      if (direct[i] === edgeId) {
        count.edges++;
        if (speeds.closed[i]) count.closedEdges++;
      } else {
        count.shortcuts++;
        if (value === CLOSED) count.closedShortcuts++;
      }
    }
    const next =
      kept === ids.length
        ? new EdgeValues(ids, values)
        : new EdgeValues(ids.slice(0, kept), values.slice(0, kept));
    const nextValue = next.ascendingLookup();
    for (let k = 0; k < this.written.size; k++) {
      const edgeId = this.written.idAt(k);
      if (nextValue(edgeId) === undefined && archive.clear(edgeId)) {
        changed++;
        touched.add(tileKeyOf(edgeId));
      }
    }
    if (touched.size) archive.touch(touched);

    this.written = next;
    this.exact = true;
    this.status.edgesWithTraffic = count.edges;
    this.status.closedEdges = count.closedEdges;
    this.status.shortcutsWithTraffic = count.shortcuts;
    this.status.closedShortcuts = count.closedShortcuts;
    this.status.lastWriteAt = new Date().toISOString();
    return changed;
  }

  /**
   * Resets every edge this process ever wrote (e.g. on shutdown). The archive is clean then,
   * and marked so: the next start has nothing to read.
   */
  clearAll(): void {
    if (!this.archive) return;
    for (let k = 0; k < this.written.size; k++) this.archive.clear(this.written.idAt(k));
    this.written = EdgeValues.empty;
    if (this.exact) this.archive.markAllClean();
    this.resetCounts();
  }

  close(): void {
    this.shortcuts?.close();
    this.shortcuts = undefined;
    this.archive?.close();
    this.archive = undefined;
    this.file = undefined;
    this.lock?.release();
  }
}

/**
 * What a slot of the archive says, in 13 bits: the speed in Valhalla's 2 km/h steps and the
 * congestion. `slotOf(slotValue(…))` is what `encodeTrafficSpeed` gives for the same numbers.
 */
const CLOSED = MAX_CONGESTION << 7;

function slotValue(speedKph: number, freeFlowKph?: number): number {
  if (speedKph <= 0) return CLOSED;
  const steps = Math.max(1, Math.round(Math.min(speedKph, MAX_SPEED_KPH) / 2));
  const congestion = freeFlowKph ? congestionFromRatio(speedKph / freeFlowKph) : 0;
  return steps | (congestion << 7);
}

function slotOf(value: number): bigint {
  return encodeTrafficSpeed({ speedKph: (value & 0x7f) * 2, congestion: value >> 7 });
}

/**
 * Written slot values by edge id, as two sorted typed arrays: 10 bytes per edge instead of ~70
 * for a Map of bigints (this is rebuilt whole on every write anyway). Both comparisons walk the
 * sorted old and new lists in order, once per pass.
 */
export class EdgeValues {
  static readonly empty = new EdgeValues(new Float64Array(0), new Uint16Array(0));
  private readonly ids: Float64Array;
  private readonly values: Uint16Array;

  /** `ids` sorted ascending, without duplicates; `values[k]` belongs to `ids[k]`. */
  constructor(ids: Float64Array, values: Uint16Array) {
    this.ids = ids;
    this.values = values;
  }

  get size(): number {
    return this.ids.length;
  }

  idAt(k: number): number {
    return this.ids[k] as number;
  }

  /** Make a fresh cursor for one pass. Call it with nondecreasing edge ids only. */
  ascendingLookup(): (edgeId: number) => number | undefined {
    let k = 0;
    return (edgeId) => {
      while (k < this.ids.length && (this.ids[k] as number) < edgeId) k++;
      return this.ids[k] === edgeId ? this.values[k] : undefined;
    };
  }
}
