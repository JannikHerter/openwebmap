import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Position } from "@openwebmap/shared";
import { hasGap, lineLengthM } from "./polyline.ts";
import type { MatchOptions, MatchResult, ValhallaClient } from "./valhalla.ts";

/** Bump when matching logic changes so cached results are recomputed. */
const MATCH_VERSION = 1;
/** Failed matches are retried after this long (e.g. after the routing graph was updated). */
const FAILED_TTL_MS = 24 * 3600_000;

export interface MatchRequest {
  coords: Position[];
  options?: MatchOptions;
  /** Expected length of the stretch in metres, used to reject implausible matches. */
  expectedLengthM?: number;
}

/**
 * Map-matching with a persistent cache. Geometries of traffic locations rarely change, so
 * each one is matched once and the result (edge ids + shape) is stored in SQLite.
 */
export class Matcher {
  private readonly db: DatabaseSync;
  private readonly getStmt: StatementSync;
  private readonly putStmt: StatementSync;
  private active = 0;
  /** Bumped when the graph changes: a match started before then is for the old graph. */
  private generation = 0;
  private readonly waiting: Array<() => void> = [];
  readonly stats = { cacheHits: 0, matched: 0, failed: 0, rejected: 0, errors: 0 };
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
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    this.getStmt = this.db.prepare("SELECT result, created_at FROM matches WHERE key = ?");
    this.putStmt = this.db.prepare(
      "INSERT OR REPLACE INTO matches (key, result, created_at) VALUES (?, ?, ?)",
    );
  }

  static keyFor(req: MatchRequest): string {
    const hash = createHash("sha1");
    hash.update(`v${MATCH_VERSION}|${JSON.stringify(req.options ?? {})}|`);
    for (const [lon, lat] of req.coords) hash.update(`${lon.toFixed(5)},${lat.toFixed(5)};`);
    return hash.digest("hex");
  }

  /** Returns a cached result without contacting Valhalla (undefined = not cached / failed). */
  cached(req: MatchRequest): MatchResult | undefined | null {
    const row = this.getStmt.get(Matcher.keyFor(req)) as
      | { result: string | null; created_at: number }
      | undefined;
    if (!row) return null;
    if (row.result === null) {
      return Date.now() - row.created_at > FAILED_TTL_MS ? null : undefined;
    }
    const result = JSON.parse(row.result) as MatchResult;
    // cached before the gap check existed: treat as no match (no full re-match needed)
    return hasGap(result.shape, req.coords) ? undefined : result;
  }

  async match(req: MatchRequest): Promise<MatchResult | undefined> {
    const cached = this.cached(req);
    if (cached !== null) {
      this.stats.cacheHits++;
      return cached;
    }
    const key = Matcher.keyFor(req);
    await this.acquire();
    const generation = this.generation;
    try {
      const result = await this.valhalla.match(req.coords, req.options);
      // the graph was rebuilt meanwhile: these edge ids are the old graph's, neither cache
      // nor use them
      if (generation !== this.generation) return undefined;
      const accepted = result && this.plausible(req, result) ? result : undefined;
      if (result && !accepted) this.stats.rejected++;
      if (accepted) this.stats.matched++;
      else this.stats.failed++;
      this.putStmt.run(key, accepted ? JSON.stringify(accepted) : null, Date.now());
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
    this.db.exec("DELETE FROM matches");
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('graph', ?)").run(version);
    return row !== undefined;
  }

  close(): void {
    this.db.close();
  }

  private plausible(req: MatchRequest, result: MatchResult): boolean {
    // pieces of a trace Valhalla couldn't follow, joined by a straight jump
    if (hasGap(result.shape, req.coords)) return false;
    const expected = req.expectedLengthM ?? lineLengthM(req.coords);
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
