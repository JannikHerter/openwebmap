import { COARSER_TILE, isCoarserTile } from "@openwebmap/shared/coarser-tile";
import type { NamedTiles } from "@openwebmap/shared/served-region";
import type { AddProtocolAction } from "maplibre-gl";
import {
  type Cache,
  EtagMismatch,
  findTile,
  type Header,
  PMTiles,
  Protocol,
  type RangeResponse,
  SharedPromiseCache,
  type Source,
  zxyToTileId,
} from "pmtiles";
import { fetchPatiently, savesData } from "../lib/http.ts";

/**
 * How the map reads its PMTiles archives (basemap, terrain, overlays …): one protocol for
 * MapLibre's `pmtiles://` sources, with three changes to the library's defaults that each
 * made tiles arrive later (measured with scripts/bench.ts):
 *
 * 1. Every byte range gets a URL of its own (`basemap.pmtiles?r=<first>-<last>`, the server
 *    ignores the query). Chrome lets only one request per URL through its HTTP cache at a
 *    time: with one URL for the whole archive, the tiles of a view came one after another,
 *    ~17 ms apart on the production server (a view of 13 tiles waited up to 400 ms). Where
 *    the gateway can, it answers with a file of its own instead of a part of one (`sliceUrl`).
 * 2. A tile that is still on its way is shared: MapLibre asks for the parent of a tile it
 *    doesn't have yet, and beyond the archive's maximum zoom (15) parent and child are the
 *    same data, so street-level views downloaded each tile two to four times.
 * 3. Recently read tiles stay in memory for a while (a few MB): a parent asked for after its
 *    child arrived comes from there too.
 */
export const pmtilesProtocol = new Protocol();

/**
 * Chrome on Windows: its cache fails with byte ranges (ERR_CACHE_OPERATION_NOT_SUPPORTED,
 * crbug.com/40542704, also with a URL per range), so the library doesn't use it there either
 * (its FetchSource). Not cached, but not queued either. Slices aren't ranges for it.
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

/**
 * The same bytes as a file of its own: the gateway answers with 200 instead of 206
 * (infra/caddy/Caddyfile). Browsers cache that like any file, for a month and also Firefox, which
 * keeps no 206, and Chrome on Windows. The URL names the archive's build (its ETag), so two
 * builds never share a cache entry.
 */
export function sliceUrl(url: string, offset: number, length: number, etag: string): string {
  const separator = url.includes("?") ? "&" : "?";
  const build = encodeURIComponent(etag.replaceAll('"', ""));
  return `${url}${separator}s=${offset}-${offset + length - 1}&b=${build}`;
}

/** The answer for an archive's header: whether its server has slices. */
export interface HeaderResponse extends RangeResponse {
  slices?: boolean;
}

/** Whether an answer has fewer bytes than its headers name. */
function isCutShort(response: Response, data: ArrayBuffer): boolean {
  if (response.status === 200)
    return data.byteLength < Number(response.headers.get("content-length"));
  const [, first, last] =
    /^bytes (\d+)-(\d+)\//.exec(response.headers.get("content-range") ?? "") ?? [];
  return last !== undefined && data.byteLength < Number(last) - Number(first) + 1;
}

/** One archive's first view. Either side can arrive first, including a tile request
 * while the worker is still decoding the directory that gives it the byte range. */
export class InitialRanges {
  private readonly ranges = new Map<
    string,
    { promise: Promise<RangeResponse | undefined>; resolve: (result?: RangeResponse) => void }
  >();
  private done = false;

  private range(key: string) {
    const queued = this.ranges.get(key);
    if (queued || this.done) return queued;
    let resolve!: (result?: RangeResponse) => void;
    const promise = new Promise<RangeResponse | undefined>((finish) => {
      resolve = finish;
    });
    const range = { promise, resolve };
    this.ranges.set(key, range);
    return range;
  }

  put(key: string, result?: RangeResponse) {
    this.range(key)?.resolve(result);
  }

  take(key: string) {
    return this.range(key)?.promise;
  }

  /** No more lookups (all done, or the view moved): only wait for downloads already started. */
  finish(inFlight?: Set<string>) {
    if (inFlight) for (const key of inFlight) this.range(key);
    this.done = true;
    for (const [key, range] of this.ranges) if (!inFlight?.has(key)) range.resolve();
  }
}

export const initialRanges = new Map<string, InitialRanges>();

export function canPrepare() {
  return navigator.onLine !== false && !savesData();
}

/** A weak ETag says nothing about the bytes. */
function strongTag(response: Response): string | null {
  const tag = response.headers.get("etag");
  return tag?.startsWith("W/") ? null : tag;
}

/** Reads byte ranges of an archive over HTTP, one URL per range. */
export class RangeSource implements Source {
  private readonly url: string;
  private readonly onChange: () => void;
  /** The header read (16 KiB) often contains the first leaf directory in full. */
  private prefix?: RangeResponse;
  /** The archive changed under us (another ETag): past the browser cache from now on. */
  private mustReload = false;
  /** The server that sent the header has slices (one with an older gateway hasn't). */
  private slices = false;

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
    const prefix = this.prefix;
    if (offset > 0 && prefix && etag === prefix.etag && offset + length <= prefix.data.byteLength) {
      signal?.throwIfAborted();
      return { ...prefix, data: prefix.data.slice(offset, offset + length) };
    }
    const key = rangeUrl(this.url, offset, length);
    const early = initialRanges.get(this.url);
    if (early && !this.mustReload) {
      const result = await early.take(key);
      signal?.throwIfAborted();
      if (result && !this.mustReload && (offset === 0 || (etag && result.etag === etag))) {
        if (offset === 0) this.opened(result);
        return result;
      }
    }
    let [response, data] = await this.read(offset, length, this.mustReload, signal, etag);
    // Chromium's cache keeps the start of a download that was cancelled, and gets only the rest. If
    // the archive has changed since, it ends the answer after the old start, without an error.
    if (isCutShort(response, data)) {
      [response, data] = await this.read(offset, length, true, signal, etag);
      if (isCutShort(response, data)) throw new Error("tile range: the answer was cut short");
    }
    const tag = strongTag(response);
    const result: HeaderResponse = {
      data,
      ...(tag ? { etag: tag } : {}),
      ...(response.headers.get("cache-control")
        ? { cacheControl: response.headers.get("cache-control") as string }
        : {}),
      ...(response.headers.get("expires")
        ? { expires: response.headers.get("expires") as string }
        : {}),
      ...(response.headers.has("x-owm-slices") ? { slices: true } : {}),
    };
    if (offset === 0) this.opened(result);
    return result;
  }

  private opened(header: HeaderResponse) {
    this.prefix = header;
    this.slices = header.slices ?? false;
  }

  private async read(
    offset: number,
    length: number,
    reload: boolean,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<[Response, ArrayBuffer]> {
    const slice = this.slices && etag ? sliceUrl(this.url, offset, length, etag) : undefined;
    const range = `bytes=${offset}-${offset + length - 1}`;
    const response = await fetchPatiently(slice ?? rangeUrl(this.url, offset, length), {
      headers: {
        ...(slice ? {} : { range }),
        // the service worker: no saved copy of the old version, however slow the server is
        ...(this.mustReload ? { "x-owm-newer": "1" } : {}),
      },
      cache: reload ? "reload" : noStore && !slice ? "no-store" : "default",
      ...(signal ? { signal } : {}),
    });
    const tag = strongTag(response);
    if (response.status === 416 || (etag && tag && tag !== etag)) {
      this.mustReload = true;
      this.prefix = undefined;
      this.onChange();
      throw new EtagMismatch(`the archive changed: ETag ${tag}, expected ${etag}`);
    }
    if (response.status >= 300) throw new Error(`tile range: HTTP ${response.status}`);
    // a server that ignores the range sends the whole file: never read that
    const size = Number(response.headers.get("content-length"));
    // (the service worker answers a slice from a saved area, with 206)
    if (slice && response.status === 200) {
      const named = response.headers.get("x-owm-slice");
      if (named !== `${offset}-${offset + length - 1}` || size !== length) {
        // the gateway went back to a version without slices since it sent the header
        void response.body?.cancel();
        this.slices = false;
        return this.read(offset, length, reload, signal, etag);
      }
    } else if (response.status === 200 && !(size <= length)) {
      void response.body?.cancel();
      throw new Error("the tile server doesn't answer range requests");
    }
    return [response, await response.arrayBuffer()];
  }
}

/**
 * PMTiles keeps rejected promises too. If a tile catches up with an early read, let it
 * use the result on success, and make its own request on failure. Waiting outside the
 * shared cache also keeps an aborted tile from cancelling a directory another tile needs.
 */
export class IndexCache implements Cache {
  private cache = new SharedPromiseCache();
  private preparing = new Map<number, Promise<unknown>>();

  // Every directory caller owns a share of the request, including calls with no
  // abort signal. Release that share on failure so a later view can try again.
  private async read<T>(
    offset: number,
    load: (cache: Cache, signal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const cache = this.cache;
    const share = offset === 0 ? undefined : new AbortController();
    const release = () => share?.abort();
    signal?.addEventListener("abort", release, { once: true });
    try {
      return await load(cache, share?.signal);
    } catch (error) {
      release();
      // Headers have no abort signal. A failed header or a new archive needs a new index.
      if (this.cache === cache && (offset === 0 || error instanceof EtagMismatch))
        this.cache = new SharedPromiseCache();
      throw error;
    } finally {
      signal?.removeEventListener("abort", release);
    }
  }

  async prepare<T>(offset: number, load: (cache: Cache, signal?: AbortSignal) => Promise<T>) {
    const pending = this.read(offset, load).catch(() => undefined);
    this.preparing.set(offset, pending);
    try {
      return await pending;
    } finally {
      if (this.preparing.get(offset) === pending) this.preparing.delete(offset);
    }
  }

  async getHeader(source: Source) {
    const pending = this.preparing.get(0);
    if (pending) await pending;
    return this.read(0, (index) => index.getHeader(source));
  }

  async getDirectory(
    source: Source,
    offset: number,
    length: number,
    h: Header,
    signal?: AbortSignal,
  ) {
    const pending = this.preparing.get(offset);
    if (pending) await pending;
    return this.read(
      offset,
      (index, caller) => index.getDirectory(source, offset, length, h, caller),
      signal,
    );
  }

  invalidate(source: Source) {
    return this.cache.invalidate(source);
  }
}

/** The archive at this URL, shared by all sources and by code that reads it directly. */
export function pmtilesArchive(url: string): PMTiles {
  const existing = pmtilesProtocol.get(url);
  if (existing) return existing;
  // a new build of the archive (an open tab during a deploy): no tiles of the old one
  const archive = new PMTiles(new RangeSource(url, () => tiles.clear()), new IndexCache());
  pmtilesProtocol.add(archive);
  return archive;
}

/**
 * Read the archive's index for the centre of a view before MapLibre asks for its tiles.
 * The header contains the root directory. A city at the next zoom usually needs just
 * one more directory (~9 kB), otherwise a round trip in front of every tile in the view.
 * Use the archive's own cache so a request in flight is shared with the tiles too.
 */
export async function prepareDirectory(url: string, [lon, lat]: [number, number], zoom: number) {
  if (
    !canPrepare() ||
    namedTiles(url) ||
    ![lon, lat, zoom].every(Number.isFinite) ||
    Math.abs(lon) >= 180 ||
    Math.abs(lat) > 85.05112878 ||
    zoom < 0
  )
    return;
  const { source, cache } = pmtilesArchive(url);
  if (!(cache instanceof IndexCache)) return;
  const h = await cache.prepare(0, (index) => index.getHeader(source));
  if (!h || lon < h.minLon || lon > h.maxLon || lat < h.minLat || lat > h.maxLat) return;
  const z = Math.min(h.maxZoom, Math.floor(zoom));
  if (z < h.minZoom || z > 26) return;
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  if (x >= n || y < 0 || y >= n) return;
  const root = await cache.prepare(h.rootDirectoryOffset, (index, signal) =>
    index.getDirectory(source, h.rootDirectoryOffset, h.rootDirectoryLength, h, signal),
  );
  if (!root) return;
  const entry = findTile(root, zxyToTileId(z, x, y));
  if (entry?.runLength !== 0) return;
  const offset = h.leafDirectoryOffset + entry.offset;
  await cache.prepare(offset, (index, signal) =>
    index.getDirectory(source, offset, entry.length, h, signal),
  );
}

export interface TileData {
  data: Uint8Array | null;
  saved?: boolean;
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
          if (this.pending.get(key)?.promise === promise) {
            this.pending.delete(key);
            this.remember(key, tile);
          }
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
        if (shared.waiting === 0) {
          if (this.pending.get(key) === shared) this.pending.delete(key);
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
    // Let existing callers finish, but a late reply from the old build must not be reused.
    this.pending.clear();
    this.recent.clear();
    this.bytes = 0;
  }

  private remember(key: string, tile: TileData) {
    if (tile.saved) return; // the next view should try the live version again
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

const TILE_URL = /^pmtiles:\/\/(.+)\/(\d+\/\d+\/\d+)$/;

/**
 * Layers whose tiles have an address each on this server (NamedTiles). Such a tile is asked for
 * there, without the archive's header and directories in front of it. All else stays as for an
 * archive, its URL too: the areas saved for offline use are parts of the archives.
 * Handed in (servedRegion.ts), as this file also runs in the startup worker.
 */
let offered: () => Readonly<Record<string, NamedTiles>> = () => ({});
export function setNamedTiles(tiles: typeof offered) {
  offered = tiles;
}
/** Paths the server no longer knows: what the app remembers of its offer is from another day. */
const gone = new Set<string>();
export function markGone(path: string) {
  gone.add(path);
}

export function namedTiles(archive: string): NamedTiles | undefined {
  const layer = /\/tiles\/([a-z-]+)\.pmtiles(\?|$)/.exec(archive)?.[1];
  const named = layer ? offered()[layer] : undefined;
  return named && !gone.has(named.path) ? named : undefined;
}

/** Whether the layer ends before this tile. */
export function isBeyond({ bounds }: NamedTiles, [z, x, y]: [z: number, x: number, y: number]) {
  if (!bounds) return false;
  const [west, south, east, north] = bounds;
  const column = (lon: number) => ((lon + 180) / 360) * 2 ** z;
  const row = (lat: number) =>
    ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
  return x + 1 <= column(west) || x >= column(east) || y + 1 <= row(north) || y >= row(south);
}

/** The tile at an address of its own, undefined if the server has no such addresses. */
export async function readNamedTile(
  address: string,
  signal?: AbortSignal,
): Promise<RangeResponse | undefined> {
  const response = await fetchPatiently(address, signal ? { signal } : {});
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`tile: HTTP ${response.status}`);
  const cacheControl = response.headers.get("cache-control");
  return { data: await response.arrayBuffer(), ...(cacheControl ? { cacheControl } : {}) };
}

async function liveTile(url: string, controller: AbortController): Promise<TileData> {
  const [, archive = "", place = ""] = TILE_URL.exec(url) ?? [];
  const named = namedTiles(archive);
  if (named) {
    const at = place.split("/").map(Number) as [number, number, number];
    if (isBeyond(named, at)) return { data: new Uint8Array() };
    // the map began with a build that had closer zooms
    if (at[0] > named.maxzoom) return { data: COARSER_TILE };
    const address = new URL(`${named.path}/${place}`, archive).href;
    const early = await initialRanges.get(archive)?.take(address);
    controller.signal.throwIfAborted();
    // (the startup worker may have found out)
    const tile =
      early ?? (gone.has(named.path) ? undefined : await readNamedTile(address, controller.signal));
    if (tile) return { data: new Uint8Array(tile.data), cacheControl: tile.cacheControl };
    markGone(named.path);
  }
  // the archive with our range reader, before the library makes one of its own
  if (archive) pmtilesArchive(archive);
  const tile = await pmtilesProtocol.tilev4({ url, type: "arrayBuffer" }, controller);
  return {
    data: tile.data instanceof Uint8Array ? tile.data : null,
    cacheControl: tile.cacheControl,
    expires: tile.expires,
  };
}

/**
 * Set by savedMap.ts: an import() here would pull Vite's preload
 * helper into this file, which needs `document` and breaks the startup worker (startup.ts).
 */
interface SavedTiles {
  load: () => Promise<typeof import("../offline/savedTiles.ts")>;
  available: (archive: string) => boolean;
  used: (archive: string) => void;
}
let savedTiles: SavedTiles | undefined;
export function setSavedTiles(saved: SavedTiles) {
  savedTiles = saved;
}

async function savedTile(url: string, signal: AbortSignal): Promise<TileData | undefined> {
  const saved = await savedTiles?.load().catch(() => undefined);
  signal.throwIfAborted();
  const tile = await saved?.savedTile(url, signal);
  return tile && { ...tile, saved: true };
}

// Like STALL_MS in sw.js, but for the whole tile. A directory can hang as easily as the
// tile itself. A miss in the saved areas must leave even a very slow live read alone.
export const STALL_MS = 1000;

const tiles = new SharedTiles(
  async (key, signal) => {
    const [url = ""] = key.split("#");
    const archive = TILE_URL.exec(url)?.[1];
    const named = archive && namedTiles(archive);
    const controller = new AbortController();
    signal.addEventListener("abort", () => controller.abort(), { once: true });
    let lookup: Promise<TileData | undefined> | undefined;
    // That there is nothing here an archive says itself, from the directory the service worker has.
    const local = () =>
      (lookup ??= savedTile(url, signal).then((tile) =>
        named || tile?.data?.byteLength ? tile : undefined,
      ));
    const live = liveTile(url, controller).then(
      async (tile): Promise<TileData> => {
        // the version the worker picked may be from before the map covered this place
        if (navigator.onLine === false && (!tile.data?.byteLength || isCoarserTile(tile.data))) {
          const saved = await local();
          if (saved?.data?.byteLength) return saved;
        }
        return tile;
      },
      async (error: unknown) => {
        const saved = controller.signal.aborted ? undefined : await local();
        if (!saved) throw error;
        return saved;
      },
    );
    let first: TileData | undefined;
    if (archive && savedTiles?.available(archive)) {
      let timer: ReturnType<typeof setTimeout>;
      const alternate = new Promise<TileData | undefined>((resolve) => {
        timer = setTimeout(() => resolve(local()), STALL_MS);
      });
      first = await Promise.race([live, alternate]).finally(() => clearTimeout(timer));
    }
    const tile = first ?? (await live);
    if (archive && tile.saved && !signal.aborted) {
      controller.abort();
      savedTiles?.used(archive);
    }
    return tile;
    // decompressed, a city's vector tiles are ~0.1–0.3 MB each
  },
  24 * 1024 * 1024,
);

/**
 * For MapLibre "this tile doesn't exist", which makes it take the coarser one (a vector source only
 * with `sparse`). No other error of ours has this status, so what fails to load stays an error.
 */
export function coarserInstead(): Error {
  return Object.assign(new Error("no tile at this zoom"), { status: 404 });
}

/** MapLibre's handler for `pmtiles://` URLs (`gl.addProtocol("pmtiles", pmtilesTile)`). */
export const pmtilesTile: AddProtocolAction = async (params, abort) => {
  // the source's TileJSON (from the archive's header, which the library keeps)
  if (!TILE_URL.test(params.url)) {
    const archive = params.url.slice("pmtiles://".length);
    const named = namedTiles(archive);
    if (named) {
      // Everywhere: liveTile knows where the layer ends, also when the server's region has grown
      // since. Said outright, as MapLibre keeps the box it has (of a saved archive) without one.
      const bounds = [-180, -85.051129, 180, 85.051129];
      const { minzoom, maxzoom } = named;
      return {
        data: { tiles: [`${params.url}/{z}/{x}/{y}`], minzoom, maxzoom, bounds, sparse: true },
      };
    }
    pmtilesArchive(archive);
    const json = await pmtilesProtocol.tilev4({ url: params.url, type: "json" }, abort);
    // offline, another saved version may reach further than this one
    if (navigator.onLine === false)
      return { data: { ...(json.data as object), sparse: true, bounds: undefined } };
    return { data: { ...(json.data as object), sparse: true } };
  }
  // a new build of the tiles under the same URL: none of the old ones
  const build = namedTiles(TILE_URL.exec(params.url)?.[1] ?? "")?.path ?? "";
  const tile = await tiles.get(`${params.url}#${build}`, abort.signal);
  if (tile.data && isCoarserTile(tile.data)) throw coarserInstead();
  return {
    // null as from the library: a raster tile the archive doesn't have (an empty vector
    // tile is an empty array). At an address of its own both are empty.
    data: (params.type === "image" && !tile.data?.byteLength ? null : tile.data) as Uint8Array,
    cacheControl: tile.cacheControl ?? null,
    expires: tile.expires ?? null,
  };
};
