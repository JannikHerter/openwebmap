import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { MAX_ZOOM, MIN_ZOOM } from "./map-image.ts";
import type { Address, PlaceLink } from "./page.ts";
import type { Draw, Result } from "./worker.ts";

/**
 * Link previews of shared places (page.ts): the address from our geocoder and the map image
 * from the basemap, drawn in a worker (map-image.ts). A link in a group chat can be fetched
 * by every member's app, so share both work in progress and finished images.
 */

export interface PreviewOptions {
  /** The basemap archive (data/tiles/basemap.pmtiles); reopened when the file is replaced. */
  basemap: string;
  /** The map's label font, a folder of glyph ranges (data/assets/fonts/Noto Sans Medium). */
  fontDir: string;
  /** Our geocoder (Photon's API), for the address. */
  geocoderUrl: string;
  fetch?: typeof fetch;
}

/** Images kept (about 100–200 kB each). */
const CACHE = 64;
/** Two drawings can overlap their file reads on one CPU thread. */
const PARALLEL = 2;
const QUEUE = 16;
const IDLE_MS = 60_000;

interface Job {
  draw: Draw;
  clients: Set<(result: Buffer | Error) => void>;
}

export class PreviewBusy extends Error {}

export class LinkPreviews {
  private readonly opts: PreviewOptions;
  private readonly fetch: typeof fetch;
  private readonly images = new Map<string, Buffer>();
  private readonly running = new Map<string, Job>();
  private readonly waiting = new Map<string, Job>();
  private worker?: Worker;
  private idle?: NodeJS.Timeout;

  constructor(opts: PreviewOptions) {
    this.opts = opts;
    this.fetch = opts.fetch ?? fetch;
  }

  /**
   * The address at the place (the geocoder's nearest object within 200 m); undefined when it
   * can't say.
   */
  async address(link: PlaceLink, lang: string | undefined): Promise<Address | undefined> {
    const q = new URLSearchParams({
      lon: String(link.lon),
      lat: String(link.lat),
      limit: "1",
      radius: "0.2",
    });
    if (lang) q.set("lang", lang);
    try {
      const res = await this.fetch(`${this.opts.geocoderUrl}/reverse?${q}`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { features?: Array<{ properties?: Address }> };
      return body.features?.[0]?.properties;
    } catch {
      return undefined;
    }
  }

  /** The map image as a PNG; throws PreviewBusy when too many are being drawn. */
  async image(
    lon: number,
    lat: number,
    zoom: number,
    name: string | undefined,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    // Include the archive in both cache and job keys. Even a late answer from
    // a drawing started before a replacement belongs only to the old map.
    const s = await stat(this.opts.basemap);
    signal?.throwIfAborted();
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom * 2) / 2));
    const key = `${s.ino}:${s.size}:${s.mtimeMs}:${lon.toFixed(6)},${lat.toFixed(6)},${z},${name ?? ""}`;
    const hit = this.images.get(key);
    if (hit) {
      // most recently used last
      this.images.delete(key);
      this.images.set(key, hit);
      return hit;
    }
    const job = this.running.get(key) ?? this.waiting.get(key);
    if (job) return this.join(job, signal);
    if (this.waiting.size >= QUEUE) throw new PreviewBusy("busy");
    const next: Job = { draw: { key, view: { lon, lat, zoom: z, name } }, clients: new Set() };
    this.waiting.set(key, next);
    const result = this.join(next, signal);
    this.dispatch();
    return result;
  }

  private join(job: Job, signal?: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const finish = (result: Buffer | Error) => {
        signal?.removeEventListener("abort", abort);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      const abort = () => {
        job.clients.delete(finish);
        // Drop abandoned queued work. A drawing already under way can still
        // answer another messenger and warm the cache.
        if (!job.clients.size) this.waiting.delete(job.draw.key);
        reject(signal?.reason);
      };
      job.clients.add(finish);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  private dispatch(): void {
    try {
      for (const [key, job] of this.waiting) {
        if (this.running.size >= PARALLEL) break;
        clearTimeout(this.idle);
        this.worker ??= this.start();
        this.worker.ref();
        this.waiting.delete(key);
        this.running.set(key, job);
        this.worker.postMessage(job.draw);
      }
    } catch (err) {
      this.close(err);
    }
  }

  /** Drawing and compressing even one map can block all the Places APIs for hundreds of ms. */
  private start(): Worker {
    const { basemap, fontDir } = this.opts;
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: { basemap, fontDir },
      // Collect short-lived tile geometry early on small hosts.
      resourceLimits: { maxYoungGenerationSizeMb: 8 },
    });
    const failed = (err: Error) => {
      if (this.worker === worker) this.close(err);
    };
    worker.on("error", failed);
    worker.on("messageerror", failed);
    worker.on("exit", (code) => failed(new Error(`preview worker exited (${code})`)));
    worker.on("message", (result: Result) => {
      if (this.worker !== worker) return;
      const job = this.running.get(result.key);
      if (!job) return;
      this.running.delete(result.key);
      if ("png" in result) {
        const { buffer, byteOffset, byteLength } = result.png;
        const png = Buffer.from(buffer, byteOffset, byteLength);
        this.images.set(result.key, png);
        if (this.images.size > CACHE) this.images.delete(this.images.keys().next().value as string);
        for (const finish of job.clients) finish(png);
      } else {
        for (const finish of job.clients) finish(new Error(result.error));
      }
      this.dispatch();
      if (this.worker === worker && !this.running.size) {
        worker.unref();
        this.idle = setTimeout(() => this.close(), IDLE_MS).unref();
      }
    });
    return worker;
  }

  /** Release the worker. After a failure a new request can retry, never a restart loop. */
  close(cause?: unknown): void {
    if (cause) console.warn(`${new Date().toISOString()} preview worker stopped`, cause);
    clearTimeout(this.idle);
    void this.worker?.terminate();
    this.worker = undefined;
    const err = new PreviewBusy("preview worker stopped");
    for (const job of [...this.running.values(), ...this.waiting.values()])
      for (const finish of job.clients) finish(err);
    this.running.clear();
    this.waiting.clear();
  }
}
