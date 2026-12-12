import { stat } from "node:fs/promises";
import { PmTiles } from "@openwebmap/shared/terrain/pmtiles";
import { Font } from "./glyphs.ts";
import { MAX_ZOOM, MIN_ZOOM, mapPng, type TileSource } from "./map-image.ts";
import type { Address, PlaceLink } from "./page.ts";

/**
 * Link previews of shared places (page.ts): the address from our geocoder and the map image
 * from the basemap, drawn here (map-image.ts). Images are kept for a while (a link in a group
 * chat is fetched by every member's app) and drawn a few at a time.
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
/** Images drawn at once (~250 ms of CPU each); more wait, and past QUEUE they're refused. */
const PARALLEL = 2;
const QUEUE = 16;

export class PreviewBusy extends Error {}

export class LinkPreviews {
  private readonly opts: PreviewOptions;
  private readonly fetch: typeof fetch;
  private readonly font: Font;
  private archive: Promise<PmTiles | undefined> | undefined;
  private identity = "";
  private checked = 0;
  private readonly images = new Map<string, Promise<Buffer>>();
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(opts: PreviewOptions) {
    this.opts = opts;
    this.fetch = opts.fetch ?? fetch;
    this.font = new Font(opts.fontDir);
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
  async image(lon: number, lat: number, zoom: number, name: string | undefined): Promise<Buffer> {
    // a replaced basemap drops the images drawn from the old one (checked once a minute)
    await this.source();
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom * 2) / 2));
    const key = `${lon.toFixed(6)},${lat.toFixed(6)},${z},${name ?? ""}`;
    const hit = this.images.get(key);
    if (hit) {
      // most recently used last
      this.images.delete(key);
      this.images.set(key, hit);
      return hit;
    }
    if (this.running + this.waiting.length >= PARALLEL + QUEUE)
      return Promise.reject(new PreviewBusy("busy"));
    const job = this.slot(async () => {
      const source = await this.source();
      if (!source) throw new Error("no basemap");
      return mapPng(source, { lon, lat, zoom: z, ...(name ? { name } : {}), font: this.font });
    });
    this.images.set(key, job);
    job.catch(() => this.images.delete(key));
    while (this.images.size > CACHE) this.images.delete(this.images.keys().next().value as string);
    return job;
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= PARALLEL) await new Promise<void>((go) => this.waiting.push(go));
    this.running++;
    try {
      return await work();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  /** The open basemap; reopened (and the images dropped) when the file was replaced. */
  private async source(): Promise<TileSource | undefined> {
    const now = Date.now();
    if (this.archive && now - this.checked < 60_000) return this.archive;
    this.checked = now;
    const s = await stat(this.opts.basemap).catch(() => undefined);
    const id = s ? `${s.ino}:${s.size}:${s.mtimeMs}` : "";
    if (id !== this.identity) {
      const old = this.archive;
      this.archive = undefined;
      // images of the old map go (not at the first open: the first image is being drawn)
      if (this.identity) this.images.clear();
      this.identity = id;
      // drawings that still read the old file finish first
      if (old)
        setTimeout(() => void old.then((a) => a?.close()).catch(() => undefined), 30_000).unref();
    }
    if (!s) return undefined;
    this.archive ??= PmTiles.open(this.opts.basemap).catch((err: Error) => {
      console.warn(`${new Date().toISOString()} basemap ${this.opts.basemap}: ${err.message}`);
      this.identity = "";
      return undefined;
    });
    return this.archive;
  }
}
