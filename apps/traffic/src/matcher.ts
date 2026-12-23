import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Position } from "@openwebmap/shared";
import { type PackedMatch, packMatch, unpackMatch } from "./packed-match.ts";
import { type CoordPool, hasGap, lineLengthM, type StoredCoords, toPositions } from "./polyline.ts";
import { placeStretch, type Stretch, stretchKey } from "./stretch.ts";
import type { LocatedEdge, MatchOptions, MatchResult, ValhallaClient } from "./valhalla.ts";

/** Bump when matching logic changes so cached results are recomputed. */
const MATCH_VERSION = 1;
/** Same for `/locate` results (the request or the fields kept from it). */
const LOCATE_VERSION = 1;
/** Same for stretches given by their two ends (the rules in `stretch.ts`). */
const STRETCH_VERSION = 1;
/** Failed matches are retried after this long (e.g. after the routing graph was updated). */
const FAILED_TTL_MS = 24 * 3600_000;
/** Matches nobody asked for this long are dropped from memory (SQLite keeps them). */
const MEMORY_TTL_MS = 3600_000;
const SWEEP_EVERY_MS = 10 * 60_000;

/**
 * A cache entry in memory: a match (packed, or as is when it can't be packed exactly), or "no
 * match" since `failedAt` (Infinity: a cached match that fails today's checks, never retried).
 */
type MemoryEntry =
  | { packed: PackedMatch; usedAt: number }
  | { result: MatchResult; usedAt: number }
  | { failedAt: number; usedAt: number };

/** Read only when needed: a prepared site unpacks its points on each access. */
type Line = Pick<MatchRequest, "coords">;

export interface MatchRequest {
  coords: Position[];
  options?: MatchOptions;
  /** Expected length of the stretch in metres, used to reject implausible matches. */
  expectedLengthM?: number;
}

/**
 * A location kept for many polls. Cache hits need only the key. Unpack the input points
 * on a miss, or when checking a result loaded from SQLite. The caller shares immutable
 * options across the table and owns a new coordinate pool for each load.
 */
export class PreparedMatch implements MatchRequest {
  readonly key: string;
  readonly options?: MatchOptions;
  readonly expectedLengthM?: number;
  private readonly line: StoredCoords;

  constructor(req: MatchRequest, pool: CoordPool) {
    this.key = Matcher.keyFor(req);
    this.options = req.options;
    this.expectedLengthM = req.expectedLengthM;
    this.line = pool.add(req.coords);
  }

  get coords(): Position[] {
    return toPositions(this.line);
  }
}

/**
 * Map-matching with a persistent cache. Geometries of traffic locations rarely change, so
 * each one is matched once and the result (edge ids + shape) is stored in SQLite.
 */
export class Matcher {
  private readonly db: DatabaseSync;
  private readonly getStmt: StatementSync;
  private readonly putStmt: StatementSync;
  private readonly getLocateStmt: StatementSync;
  private readonly putLocateStmt: StatementSync;
  private active = 0;
  /** Bumped when the graph changes: a match started before then is for the old graph. */
  private generation = 0;
  private readonly waiting: Array<() => void> = [];
  /**
   * The matches in use, in memory: the sources ask for the same ~60k locations every poll,
   * and reading and parsing them from SQLite each time was most of a poll's work.
   */
  private readonly memory = new Map<string, MemoryEntry>();
  private lastSweep = Date.now();
  /** Cache keys of long-lived coordinate arrays (site tables): hashing them is not free. */
  private readonly keys = new WeakMap<Position[], { options: string; key: string }>();
  /** `/locate` results in use (bridges, stations, slow edges: some thousands at most, never swept). */
  private readonly located = new Map<string, LocatedEdge[]>();
  readonly stats = {
    cacheHits: 0,
    matched: 0,
    failed: 0,
    rejected: 0,
    errors: 0,
    located: 0,
    locateCacheHits: 0,
  };
  private readonly valhalla: ValhallaClient;
  private readonly concurrency: number;

  constructor(valhalla: ValhallaClient, cachePath: string, concurrency = 6) {
    this.valhalla = valhalla;
    this.concurrency = concurrency;
    mkdirSync(dirname(cachePath), { recursive: true });
    this.db = new DatabaseSync(cachePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS matches (
        key TEXT PRIMARY KEY,
        result TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS locates (
        key TEXT PRIMARY KEY,
        result TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    this.getStmt = this.db.prepare("SELECT result, created_at FROM matches WHERE key = ?");
    this.putStmt = this.db.prepare(
      "INSERT OR REPLACE INTO matches (key, result, created_at) VALUES (?, ?, ?)",
    );
    this.getLocateStmt = this.db.prepare("SELECT result FROM locates WHERE key = ?");
    this.putLocateStmt = this.db.prepare(
      "INSERT OR REPLACE INTO locates (key, result, created_at) VALUES (?, ?, ?)",
    );
  }

  static keyFor(req: MatchRequest): string {
    return keyOf(req, JSON.stringify(req.options ?? {}));
  }

  private key(req: MatchRequest): string {
    if (req instanceof PreparedMatch) return req.key;
    const options = JSON.stringify(req.options ?? {});
    const known = this.keys.get(req.coords);
    if (known?.options === options) return known.key;
    const key = keyOf(req, options);
    this.keys.set(req.coords, { options, key });
    return key;
  }

  /** Returns a cached result without contacting Valhalla (undefined = not cached / failed). */
  cached(req: MatchRequest): MatchResult | undefined | null {
    return this.lookup(this.key(req), req);
  }

  private lookup(key: string, line: Line | undefined): MatchResult | undefined | null {
    const now = Date.now();
    if (now - this.lastSweep > SWEEP_EVERY_MS) this.sweep(now);
    let entry = this.memory.get(key);
    if (!entry) {
      entry = this.load(key, line);
      if (!entry) return null;
      this.memory.set(key, entry);
    }
    entry.usedAt = now;
    if ("packed" in entry) return unpackMatch(entry.packed);
    // a copy each time, as unpacking gives: callers may keep or change what they get
    if ("result" in entry) return structuredClone(entry.result);
    return now - entry.failedAt > FAILED_TTL_MS ? null : undefined;
  }

  /** The SQLite row of a key as a memory entry (undefined = not cached). */
  private load(key: string, line: Line | undefined): MemoryEntry | undefined {
    const row = this.getStmt.get(key) as { result: string | null; created_at: number } | undefined;
    if (!row) return undefined;
    if (row.result === null) return { failedAt: row.created_at, usedAt: 0 };
    const result = JSON.parse(row.result) as MatchResult;
    // cached before the gap check existed: treat as no match (no full re-match needed)
    // (stretches have no line to compare with; they were checked when they were placed)
    if (line && hasGap(result.shape, line.coords))
      return { failedAt: Number.POSITIVE_INFINITY, usedAt: 0 };
    return this.entryOf(result);
  }

  private entryOf(result: MatchResult): MemoryEntry {
    const packed = packMatch(result);
    return packed ? { packed, usedAt: 0 } : { result, usedAt: 0 };
  }

  private sweep(now: number): void {
    this.lastSweep = now;
    for (const [key, entry] of this.memory)
      if (now - entry.usedAt > MEMORY_TTL_MS) this.memory.delete(key);
  }

  async match(req: MatchRequest): Promise<MatchResult | undefined> {
    return this.resolve(this.key(req), req, async () => {
      const { coords, options, expectedLengthM } = req;
      const result = await this.valhalla.match(coords, options);
      return result && { result, accepted: this.plausible(coords, expectedLengthM, result) };
    });
  }

  /**
   * The edges of a stretch given by its two ends (`stretch.ts`), or undefined when it can't be
   * placed with confidence. Cached like matches.
   */
  async place(stretch: Stretch): Promise<MatchResult | undefined> {
    const key = `stretch${STRETCH_VERSION}|${stretchKey(stretch)}`;
    return this.resolve(key, undefined, async () => {
      const placed = await placeStretch(this.valhalla, stretch);
      return "match" in placed ? { result: placed.match, accepted: true } : undefined;
    });
  }

  /** The cached answer for a key, or `ask`'s (one of `concurrency` at a time), then cached. */
  private async resolve(
    key: string,
    line: Line | undefined,
    ask: () => Promise<{ result: MatchResult; accepted: boolean } | undefined>,
  ): Promise<MatchResult | undefined> {
    const cached = this.lookup(key, line);
    if (cached !== null) {
      this.stats.cacheHits++;
      return cached;
    }
    await this.acquire();
    const generation = this.generation;
    try {
      const answer = await ask();
      // the graph was rebuilt meanwhile: these edge ids are the old graph's, neither cache
      // nor use them
      if (generation !== this.generation) return undefined;
      const accepted = answer?.accepted ? answer.result : undefined;
      if (answer && !accepted) this.stats.rejected++;
      if (accepted) this.stats.matched++;
      else this.stats.failed++;
      const at = Date.now();
      this.putStmt.run(key, accepted ? JSON.stringify(accepted) : null, at);
      const entry = accepted ? this.entryOf(accepted) : { failedAt: at, usedAt: 0 };
      entry.usedAt = at;
      this.memory.set(key, entry);
      return accepted;
    } catch (err) {
      // Valhalla unavailable etc. — don't cache, try again next cycle
      this.stats.errors++;
      throw err;
    } finally {
      this.release();
    }
  }

  /**
   * The edges near a point (Valhalla `/locate`), cached like matches: a point location (a
   * bridge) is located once per graph build, not on every poll. "No road nearby" is cached
   * too — it is a property of the graph. The result is shared: don't change it.
   */
  async locate(point: Position, radiusM: number): Promise<readonly LocatedEdge[]> {
    const [lon, lat] = point;
    const key = `v${LOCATE_VERSION}|${radiusM}|${lon.toFixed(6)},${lat.toFixed(6)}`;
    let edges = this.located.get(key);
    if (!edges) {
      const row = this.getLocateStmt.get(key) as { result: string } | undefined;
      if (row) {
        edges = JSON.parse(row.result) as LocatedEdge[];
        this.located.set(key, edges);
      }
    }
    if (edges) {
      this.stats.locateCacheHits++;
      return edges;
    }
    await this.acquire();
    const generation = this.generation;
    try {
      const found = await this.valhalla.locate(point, radiusM);
      // the graph was rebuilt meanwhile: old edge ids, neither cache nor use them
      if (generation !== this.generation) return [];
      this.stats.located++;
      this.putLocateStmt.run(key, JSON.stringify(found), Date.now());
      this.located.set(key, found);
      return found;
    } catch (err) {
      this.stats.errors++;
      throw err;
    } finally {
      this.release();
    }
  }

  /**
   * Ties the cache to one build of the routing graph. Edge ids (GraphIds) change when the
   * graph is rebuilt, so cached matches of an older build must not be used: they would put
   * speeds and closures on the wrong roads. Returns true if the cache was cleared.
   */
  setGraphVersion(version: string): boolean {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'graph'").get() as
      | { value: string }
      | undefined;
    if (row?.value === version) return false;
    this.generation++;
    this.memory.clear();
    this.located.clear();
    this.db.exec("DELETE FROM matches; DELETE FROM locates");
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('graph', ?)").run(version);
    return row !== undefined;
  }

  close(): void {
    this.db.close();
  }

  private plausible(
    coords: Position[],
    expectedLengthM: number | undefined,
    result: MatchResult,
  ): boolean {
    // pieces of a trace Valhalla couldn't follow, joined by a straight jump
    if (hasGap(result.shape, coords)) return false;
    const expected = expectedLengthM ?? lineLengthM(coords);
    if (expected < 30) return result.lengthM > 0;
    const ratio = result.lengthM / expected;
    return ratio > 0.6 && ratio < 1.6;
  }

  private async acquire(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  private release(): void {
    this.active--;
    this.waiting.shift()?.();
  }
}

function keyOf(req: MatchRequest, options: string): string {
  const hash = createHash("sha1");
  hash.update(`v${MATCH_VERSION}|${options}|`);
  for (const [lon, lat] of req.coords) hash.update(`${lon.toFixed(5)},${lat.toFixed(5)};`);
  return hash.digest("hex");
}
