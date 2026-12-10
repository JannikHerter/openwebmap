import { mkdirSync } from "node:fs";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ImagerySource, upstreamUrl } from "./imagery.ts";

/**
 * Disk cache + polite fetching for imagery tiles.
 * - Tiles are kept for `ttlMs` (orthophotos change every 1–3 years); a stale tile is
 *   refetched, and served stale if the publisher is down.
 * - The cache is size-limited; the least recently written tiles go first.
 * - Per publisher: at most `concurrency` requests at a time and `ratePerSecond` on average
 *   (token bucket, bursts up to `burst`). Requests wait up to 10 s for a slot (a map view
 *   loads ~30 tiles at once); beyond that, or with `maxQueue` waiting, we answer 503, so a
 *   client scraping through us can't turn into a flood on the publisher's WMS.
 * - After 5 failures in a row a publisher is paused for a minute.
 * Nothing from the browser's request (IP, cookies, headers) is forwarded.
 */

export interface ImageryTile {
  body: Buffer;
  contentType: string;
}

export type FetchResult =
  | { status: "ok"; tile: ImageryTile; cached: boolean }
  | { status: "busy" }
  | { status: "error" };

export interface TileCacheOptions {
  dir: string;
  maxBytes: number;
  ttlMs: number;
  userAgent: string;
  concurrency: number;
  ratePerSecond: number;
  burst?: number;
  maxQueue?: number;
  /** How long a request may wait for a slot. */
  maxWaitMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Budget {
  tokens: number;
  updatedAt: number;
  active: number;
  waiting: number;
  failures: number;
  pausedUntil: number;
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export class TileCache {
  private readonly opts: Required<TileCacheOptions>;
  private readonly budgets = new Map<string, Budget>();
  private readonly inflight = new Map<string, Promise<FetchResult>>();
  private writes = 0;
  private pruning: Promise<void> | undefined;

  constructor(options: TileCacheOptions) {
    this.opts = {
      fetch: globalThis.fetch,
      now: Date.now,
      burst: options.ratePerSecond * 4,
      maxQueue: 200,
      maxWaitMs: 10_000,
      ...options,
    };
    mkdirSync(this.opts.dir, { recursive: true });
  }

  /** `transparent`: see `upstreamUrl`; cached apart from the plain tile. */
  async get(
    source: ImagerySource,
    z: number,
    x: number,
    y: number,
    transparent = false,
  ): Promise<FetchResult> {
    const key = `${source.id}/${z}-${x}-${y}${transparent ? "-t" : ""}`;
    const cached = await this.read(key);
    if (cached && this.opts.now() - cached.mtimeMs < this.opts.ttlMs) {
      return { status: "ok", tile: cached.tile, cached: true };
    }
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.fetchAndStore(source, key, upstreamUrl(source, z, x, y, transparent)).finally(
        () => this.inflight.delete(key),
      );
      this.inflight.set(key, pending);
    }
    const result = await pending;
    // the publisher is busy or down: an outdated tile is better than none
    if (result.status !== "ok" && cached) return { status: "ok", tile: cached.tile, cached: true };
    return result;
  }

  private async read(key: string): Promise<{ tile: ImageryTile; mtimeMs: number } | undefined> {
    for (const [type, ext] of Object.entries(EXT)) {
      const file = join(this.opts.dir, `${key}.${ext}`);
      try {
        const [body, st] = await Promise.all([readFile(file), stat(file)]);
        return { tile: { body, contentType: type }, mtimeMs: st.mtimeMs };
      } catch {
        // not cached in this format
      }
    }
    return undefined;
  }

  private budget(id: string): Budget {
    let b = this.budgets.get(id);
    if (!b) {
      const tokens = this.opts.burst;
      b = {
        tokens,
        updatedAt: this.opts.now(),
        active: 0,
        waiting: 0,
        failures: 0,
        pausedUntil: 0,
      };
      this.budgets.set(id, b);
    }
    return b;
  }

  /** Takes a request slot from the publisher's budget (waiting a bit if needed), or says no. */
  private async acquire(id: string): Promise<boolean> {
    const b = this.budget(id);
    if (b.waiting >= this.opts.maxQueue) return false;
    const deadline = this.opts.now() + this.opts.maxWaitMs;
    b.waiting += 1;
    try {
      for (;;) {
        const now = this.opts.now();
        b.tokens = Math.min(
          this.opts.burst,
          b.tokens + ((now - b.updatedAt) / 1000) * this.opts.ratePerSecond,
        );
        b.updatedAt = now;
        if (now < b.pausedUntil) return false;
        if (b.active < this.opts.concurrency && b.tokens >= 1) {
          b.tokens -= 1;
          b.active += 1;
          return true;
        }
        if (now >= deadline) return false;
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      b.waiting -= 1;
    }
  }

  private release(id: string, ok: boolean): void {
    const b = this.budgets.get(id);
    if (!b) return;
    b.active -= 1;
    b.failures = ok ? 0 : b.failures + 1;
    if (b.failures >= 5) {
      b.pausedUntil = this.opts.now() + 60_000;
      b.failures = 0;
    }
  }

  private async fetchAndStore(
    source: ImagerySource,
    key: string,
    url: string,
  ): Promise<FetchResult> {
    if (!(await this.acquire(source.id))) return { status: "busy" };
    let ok = false;
    try {
      const res = await this.opts.fetch(url, {
        headers: { "user-agent": this.opts.userAgent },
        signal: AbortSignal.timeout(20_000),
      });
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
      const ext = EXT[contentType];
      if (!res.ok || !ext) return { status: "error" };
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length === 0 || body.length > 4 * 1024 * 1024) return { status: "error" };
      ok = true;
      await this.store(key, ext, body);
      return { status: "ok", tile: { body, contentType }, cached: false };
    } catch {
      return { status: "error" };
    } finally {
      this.release(source.id, ok);
    }
  }

  private async store(key: string, ext: string, body: Buffer): Promise<void> {
    const file = join(this.opts.dir, `${key}.${ext}`);
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, body);
      await rename(tmp, file);
      // a tile stored before in another format would shadow this one
      for (const other of Object.values(EXT)) {
        if (other !== ext) await rm(join(this.opts.dir, `${key}.${other}`), { force: true });
      }
    } catch {
      await rm(tmp, { force: true });
    }
    if (++this.writes % 500 === 0) void this.prune();
  }

  /** Deletes the oldest tiles while the cache is over its size limit. */
  prune(): Promise<void> {
    this.pruning ??= this.doPrune().finally(() => {
      this.pruning = undefined;
    });
    return this.pruning;
  }

  private async doPrune(): Promise<void> {
    const files: Array<{ path: string; size: number; at: number }> = [];
    let total = 0;
    for (const sub of await readdir(this.opts.dir).catch(() => [])) {
      const dir = join(this.opts.dir, sub);
      for (const name of await readdir(dir).catch(() => [])) {
        const path = join(dir, name);
        const st = await stat(path).catch(() => undefined);
        if (!st?.isFile()) continue;
        files.push({ path, size: st.size, at: st.mtimeMs });
        total += st.size;
      }
    }
    if (total <= this.opts.maxBytes) return;
    files.sort((a, b) => a.at - b.at);
    // prune to 90 % so we don't run again right after the next few writes
    for (const f of files) {
      if (total <= this.opts.maxBytes * 0.9) break;
      await rm(f.path, { force: true });
      total -= f.size;
    }
  }
}
