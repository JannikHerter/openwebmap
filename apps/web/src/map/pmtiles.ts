import type { AddProtocolAction } from "maplibre-gl";
import { EtagMismatch, PMTiles, Protocol, type RangeResponse, type Source } from "pmtiles";

/**
 * How the map reads its PMTiles archives (basemap, terrain, overlays …): one protocol for
 * MapLibre's `pmtiles://` sources, with three changes to the library's defaults that each
 * made tiles arrive later (measured with scripts/bench.ts):
 *
 * 1. Every byte range gets a URL of its own (`basemap.pmtiles?r=<first>-<last>`, the server
 *    ignores the query). Chrome lets only one request per URL through its HTTP cache at a
 *    time: with one URL for the whole archive, the tiles of a view came one after another,
 *    ~17 ms apart on the production server (a view of 13 tiles waited up to 400 ms). Each
 *    range is still cached by the browser (Cache-Control of /tiles/), and the service
 *    worker reads the range header as before (public/sw.js).
 * 2. A tile that is still on its way is shared: MapLibre asks for the parent of a tile it
 *    doesn't have yet, and beyond the archive's maximum zoom (15) parent and child are the
 *    same data, so street-level views downloaded each tile two to four times.
 * 3. Recently read tiles stay in memory for a while (a few MB): a parent asked for after its
 *    child arrived comes from there too.
 */
export const pmtilesProtocol = new Protocol();

/**
 * Chrome on Windows: the library's own workaround (its FetchSource), whose cache returned
 * wrong data for byte ranges there. Not cached, but not queued either.
 */
const noStore =
  typeof navigator !== "undefined" &&
  navigator.userAgent.includes("Windows") &&
  /Chrome|Chromium|Edg|OPR|Brave/.test(navigator.userAgent);

/** The URL of one byte range of an archive: a cache entry of its own (see above). */
export function rangeUrl(url: string, offset: number, length: number): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}r=${offset}-${offset + length - 1}`;
}

/** Reads byte ranges of an archive over HTTP, one URL per range. */
export class RangeSource implements Source {
  private readonly url: string;
  private readonly onChange: () => void;
  /** The archive changed under us (another ETag): past the browser cache from now on. */
  private mustReload = false;

  constructor(url: string, onChange: () => void = () => {}) {
    this.url = url;
    this.onChange = onChange;
  }

  getKey() {
    return this.url;
  }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    const range = `bytes=${offset}-${offset + length - 1}`;
    const response = await fetch(rangeUrl(this.url, offset, length), {
      headers: { range },
      cache: this.mustReload ? "reload" : noStore ? "no-store" : "default",
      ...(signal ? { signal } : {}),
    });
    let tag = response.headers.get("etag");
    if (tag?.startsWith("W/")) tag = null;
    if (response.status === 416 || (etag && tag && tag !== etag)) {
      this.mustReload = true;
      this.onChange();
      throw new EtagMismatch(`the archive changed: ETag ${tag}, expected ${etag}`);
    }
    if (response.status >= 300) throw new Error(`tile range: HTTP ${response.status}`);
    // a server that ignores the range sends the whole file: never read that
    const size = Number(response.headers.get("content-length"));
    if (response.status === 200 && !(size <= length)) {
      throw new Error("the tile server doesn't answer range requests");
    }
    return {
      data: await response.arrayBuffer(),
      ...(tag ? { etag: tag } : {}),
      ...(response.headers.get("cache-control")
        ? { cacheControl: response.headers.get("cache-control") as string }
        : {}),
      ...(response.headers.get("expires")
        ? { expires: response.headers.get("expires") as string }
        : {}),
    };
  }
}

/** The archive at this URL, shared by all sources and by code that reads it directly. */
export function pmtilesArchive(url: string): PMTiles {
  const existing = pmtilesProtocol.get(url);
  if (existing) return existing;
  // a new build of the archive (an open tab during a deploy): no tiles of the old one
  const archive = new PMTiles(new RangeSource(url, () => tiles.clear()));
  pmtilesProtocol.add(archive);
  return archive;
}

export interface TileData {
  data: Uint8Array | null;
  cacheControl?: string | undefined;
  expires?: string | undefined;
}

function abortError(): Error {
  return new DOMException("aborted", "AbortError");
}

/**
 * Shares loads of the same key while they are on their way, and keeps the latest results
 * (up to `maxBytes`). Every caller gets its own copy: MapLibre hands the buffer over to a
 * worker, which leaves the sender's copy empty. A load is cancelled when every caller that
 * waits for it has given up.
 */
export class SharedTiles {
  private readonly load: (key: string, signal: AbortSignal) => Promise<TileData>;
  private readonly maxBytes: number;
  private readonly pending = new Map<
    string,
    { promise: Promise<TileData>; controller: AbortController; waiting: number }
  >();
  /** Oldest first (a Map keeps insertion order). */
  private readonly recent = new Map<string, TileData>();
  private bytes = 0;

  constructor(load: (key: string, signal: AbortSignal) => Promise<TileData>, maxBytes: number) {
    this.load = load;
    this.maxBytes = maxBytes;
  }

  get(key: string, signal: AbortSignal): Promise<TileData> {
    if (signal.aborted) return Promise.reject(abortError());
    const hit = this.recent.get(key);
    if (hit) {
      // most recently used: to the end
      this.recent.delete(key);
      this.recent.set(key, hit);
      return Promise.resolve(copy(hit));
    }
    let entry = this.pending.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = this.load(key, controller.signal).then(
        (tile) => {
          if (this.pending.get(key)?.promise === promise) this.pending.delete(key);
          this.remember(key, tile);
          return tile;
        },
        (err: unknown) => {
          if (this.pending.get(key)?.promise === promise) this.pending.delete(key);
          throw err;
        },
      );
      // no unhandled rejection when every caller has given up already
      promise.catch(() => {});
      entry = { promise, controller, waiting: 0 };
      this.pending.set(key, entry);
    }
    const shared = entry;
    shared.waiting += 1;
    return new Promise<TileData>((resolve, reject) => {
      const onAbort = () => {
        shared.waiting -= 1;
        if (shared.waiting === 0 && this.pending.get(key) === shared) {
          this.pending.delete(key);
          shared.controller.abort();
        }
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      shared.promise.then(
        (tile) => {
          signal.removeEventListener("abort", onAbort);
          if (!signal.aborted) resolve(copy(tile));
        },
        (err: unknown) => {
          signal.removeEventListener("abort", onAbort);
          if (!signal.aborted) reject(err);
        },
      );
    });
  }

  clear() {
    this.recent.clear();
    this.bytes = 0;
  }

  private remember(key: string, tile: TileData) {
    // no tile there (sparse overlays; empty data for a vector archive, null for a raster one):
    // the archive's directory answers that without a request
    const size = tile.data?.byteLength ?? 0;
    if (size === 0 || size > this.maxBytes / 4) return;
    const old = this.recent.get(key);
    if (old) {
      this.recent.delete(key);
      this.bytes -= old.data?.byteLength ?? 0;
    }
    this.recent.set(key, tile);
    this.bytes += size;
    for (const [oldest, value] of this.recent) {
      if (this.bytes <= this.maxBytes) break;
      this.recent.delete(oldest);
      this.bytes -= value.data?.byteLength ?? 0;
    }
  }
}

function copy(tile: TileData): TileData {
  return { ...tile, data: tile.data ? tile.data.slice() : null };
}

const TILE_URL = /^pmtiles:\/\/(.+)\/\d+\/\d+\/\d+$/;

const tiles = new SharedTiles(
  async (url, signal) => {
    // the archive with our range reader, before the library makes one of its own
    const archive = TILE_URL.exec(url)?.[1];
    if (archive) pmtilesArchive(archive);
    const controller = new AbortController();
    signal.addEventListener("abort", () => controller.abort(), { once: true });
    const tile = await pmtilesProtocol.tilev4({ url, type: "arrayBuffer" }, controller);
    return {
      data: tile.data instanceof Uint8Array ? tile.data : null,
      cacheControl: tile.cacheControl,
      expires: tile.expires,
    };
    // decompressed, a city's vector tiles are ~0.1–0.3 MB each
  },
  24 * 1024 * 1024,
);

/** MapLibre's handler for `pmtiles://` URLs (`gl.addProtocol("pmtiles", pmtilesTile)`). */
export const pmtilesTile: AddProtocolAction = async (params, abort) => {
  // the source's TileJSON (from the archive's header, which the library keeps)
  if (!TILE_URL.test(params.url)) {
    pmtilesArchive(params.url.slice("pmtiles://".length));
    const json = await pmtilesProtocol.tilev4({ url: params.url, type: "json" }, abort);
    return { data: json.data as object };
  }
  const tile = await tiles.get(params.url, abort.signal);
  return {
    // null as from the library: a raster tile the archive doesn't have (an empty vector
    // tile is an empty array)
    data: tile.data as Uint8Array,
    cacheControl: tile.cacheControl ?? null,
    expires: tile.expires ?? null,
  };
};
