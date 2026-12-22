import { mkdirSync } from "node:fs";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ImagerySource, TILE_SIZE, type TileLayer, upstreamUrl } from "./imagery.ts";
import { PublisherQueue, SharedWork } from "./imagery-queue.ts";
import { decodePng, encodePng, type Rgba, stack } from "./png.ts";

/**
 * Disk cache + polite fetching for imagery tiles.
 * - Tiles are kept for `ttlMs` (orthophotos change every 1–3 years); a stale tile is
 *   refetched, and served stale if the publisher is down.
 * - The cache is size-limited; the least recently written tiles go first.
 * - Per publisher: at most `concurrency` requests at a time and `ratePerSecond` on average
 *   (token bucket, bursts up to `burst`). Requests wait up to 10 s for a slot (a map view
 *   loads ~30 tiles at once); beyond that, or with `maxQueue` waiting, we answer 503, so a
 *   client scraping through us can't turn into a flood on the publisher's WMS.
 * - A tile whose last client has gone (`signal`) leaves that queue; once the publisher is
 *   asked, the answer is fetched and kept anyway.
 * - After 5 failures in a row a publisher is paused for a minute.
 * - At a border, the publishers' transparent tiles are stacked into one PNG, which is kept
 *   like theirs (`getStacked`).
 * Nothing from the browser's request (IP, cookies, headers) is forwarded.
 */

export interface ImageryTile {
  body: Buffer;
  contentType: string;
}

export type FetchResult =
  /** `stale`: an outdated copy, as the publisher failed. */
  | { status: "ok"; tile: ImageryTile; cached: boolean; stale?: boolean }
  | { status: "busy" }
  | { status: "error" };

export type StackedResult =
  | {
      status: "ok";
      tile: ImageryTile;
      /** The sources in the tile, top first. */
      drawn: string[];
      /** False when a publisher failed and its photos are missing: ask again soon. */
      complete: boolean;
    }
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

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export class TileCache {
  private readonly opts: Required<TileCacheOptions>;
  private readonly queues = new Map<string, PublisherQueue>();
  private readonly tiles = new SharedWork<FetchResult>();
  private readonly stacks = new SharedWork<StackedResult>();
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

  /**
   * A tile of one publisher; `transparent` (a WMS only: a WMTS sends what it has) as a PNG
   * that is transparent where the publisher has no photos, cached apart from the JPEG.
   * `signal` aborts when the client has gone; what it gets then ("busy") nobody sees.
   */
  async get(
    source: ImagerySource,
    z: number,
    x: number,
    y: number,
    transparent = false,
    signal?: AbortSignal,
  ): Promise<FetchResult> {
    const clear = transparent && source.upstream.kind === "wms";
    const key = `${source.id}/${clear ? "t" : ""}${z}-${x}-${y}`;
    const cached = await this.read(key);
    if (cached && this.opts.now() - cached.mtimeMs < this.opts.ttlMs) {
      return { status: "ok", tile: cached.tile, cached: true };
    }
    const result = await this.tiles.join(key, signal, () => {
      const queue = this.queue(source.id);
      const { granted, leave } = queue.wait();
      const url = upstreamUrl(source, z, x, y, clear);
      return { result: this.fetchAndStore(queue, granted, key, url), leave };
    });
    if (!result) return { status: "busy" };
    // the publisher is busy or down: an outdated tile is better than none
    if (result.status !== "ok" && cached)
      return { status: "ok", tile: cached.tile, cached: true, stale: true };
    return result;
  }

  /**
   * The layers of a tile (imagery.ts `tileLayers`, bottom first) stacked into one PNG. A
   * publisher that is busy: "busy", as with one publisher. One that fails (or answers with
   * an outdated copy): the others' photos (or the copy), not kept, so a later request tries
   * again; an outdated stacked tile is better.
   */
  async getStacked(
    layers: TileLayer[],
    z: number,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<StackedResult> {
    const ids = layers.map((l) => l.source.id).reverse();
    const key = `stacked/${ids.join("+")}-${z}-${x}-${y}`;
    const cached = await this.read(key);
    if (cached && this.opts.now() - cached.mtimeMs < this.opts.ttlMs)
      return { status: "ok", tile: cached.tile, drawn: ids, complete: true };
    const result = await this.stacks.join(key, signal, () => {
      const gone = new AbortController();
      const leave = () => {
        gone.abort();
        return true;
      };
      return { result: this.stack(key, layers, z, x, y, gone.signal), leave };
    });
    if (!result) return { status: "busy" };
    // outdated: served, but asked for again soon (as incomplete)
    if (cached && (result.status !== "ok" || !result.complete))
      return { status: "ok", tile: cached.tile, drawn: ids, complete: false };
    return result;
  }

  private async stack(
    key: string,
    layers: TileLayer[],
    z: number,
    x: number,
    y: number,
    signal: AbortSignal,
  ): Promise<StackedResult> {
    const results = await Promise.all(
      layers.map((l) => this.get(l.source, z, x, y, l.transparent, signal)),
    );
    if (results.some((r) => r.status === "busy")) return { status: "busy" };
    const drawn: Array<{ id: string; image: Rgba }> = [];
    results.forEach((r, i) => {
      const id = layers[i]?.source.id;
      if (r.status !== "ok" || !id) return;
      try {
        drawn.push({ id, image: decodePng(r.tile.body, TILE_SIZE) });
      } catch (err) {
        console.warn(`imagery ${id} ${z}/${x}/${y}: ${(err as Error).message}`);
      }
    });
    if (drawn.length === 0) return { status: "error" };
    const body = encodePng(stack(drawn.map((d) => d.image)));
    // an outdated part isn't kept either: it would stay for another TTL
    const complete =
      drawn.length === layers.length && results.every((r) => r.status === "ok" && !r.stale);
    if (complete) await this.store(key, "png", body);
    return {
      status: "ok",
      tile: { body, contentType: "image/png" },
      drawn: drawn.map((d) => d.id).reverse(),
      complete,
    };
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

  private queue(id: string): PublisherQueue {
    let queue = this.queues.get(id);
    if (!queue) {
      queue = new PublisherQueue(this.opts);
      this.queues.set(id, queue);
    }
    return queue;
  }

  private async fetchAndStore(
    queue: PublisherQueue,
    granted: Promise<boolean>,
    key: string,
    url: string,
  ): Promise<FetchResult> {
    // paused after failures: the publisher is down, not busy (a border tile shows the
    // neighbours' photos then)
    if (!(await granted)) return { status: queue.paused ? "error" : "busy" };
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
      queue.done(ok);
    }
  }

  private async store(key: string, ext: string, body: Buffer): Promise<void> {
    const file = join(this.opts.dir, `${key}.${ext}`);
    mkdirSync(join(file, ".."), { recursive: true });
    const write = ++this.writes;
    // a name of its own: an abandoned stack may still be written when the next one is
    const tmp = `${file}.${process.pid}.${write}.tmp`;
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
    if (write % 500 === 0) void this.prune();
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
