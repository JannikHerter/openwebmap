import { mkdirSync } from "node:fs";
import { opendir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { groundColours } from "./ground.ts";
import {
  HISTORIC_SOURCES,
  IMAGERY_SOURCES,
  type ImagerySource,
  MOSAIC_MAX_ZOOM,
  TILE_SIZE,
  type TileLayer,
  upstreamUrl,
} from "./imagery.ts";
import { PublisherQueue, SharedWork, type Work } from "./imagery-queue.ts";
import { cutJpeg } from "./jpeg-crop.ts";
import { decodeJpeg } from "./jpeg-decode.ts";
import {
  clearCollar,
  crop,
  decodePng,
  encodePng,
  enlarge,
  isPng,
  type Rgba,
  stack,
} from "./png.ts";

/**
 * Disk cache + polite fetching for imagery tiles.
 * - Tiles are kept for `ttlMs` (orthophotos change every 1–3 years); a stale tile is
 *   refetched, and served stale if the publisher is down.
 * - The cache is size-limited, all publishers together; the least recently written tiles go
 *   first. More publishers make it fuller, not larger.
 * - Per publisher (a server, or an explicit group including mirrors): at most `concurrency` requests at a time and `ratePerSecond` on average
 *   (token bucket, bursts up to `burst`). Requests wait up to 10 s for a slot (a map view
 *   loads ~30 tiles at once); beyond that, or with `maxQueue` waiting, we answer 503, so a
 *   client scraping through us can't turn into a flood on the publisher's WMS.
 * - A tile whose last client has gone (`signal`) leaves that queue; once the publisher is
 *   asked, the answer is fetched and kept anyway.
 * - Tiles that wait next to each other for a WMS are asked for as one image and cut without
 *   loss (jpeg-crop.ts), where the source allows it (`blocksFrom`): one request and one slot
 *   for up to 8 tiles, and never a tile nobody waits for.
 * - Further in than a publisher's last zoom (`maxZoom`), a tile is the part of that zoom's tile,
 *   cut out and not enlarged: the maps draw a tile of any size over its whole square.
 * - After 5 failures in a row a source is paused for a minute; the others of its server go on.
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
  | { status: "ok"; tile: ImageryTile; cached: boolean; stale?: boolean; expiresAt?: number }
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

/** A tile that waits for its publisher, or is on its way from there. */
interface WantedTile {
  source: ImagerySource;
  z: number;
  x: number;
  y: number;
  /** As a transparent PNG. */
  clear: boolean;
  key: string;
  answer: (result: FetchResult) => void;
  leave: () => boolean;
}

/** Tiles next to each other, row by row. */
interface Block {
  cols: number;
  rows: number;
  tiles: WantedTile[];
}

/**
 * At most this many tiles in one request, and this many in a row or column. Larger ones save
 * little more and take the publisher, and us cutting them, longer.
 */
const BLOCK_TILES = 8;
const BLOCK_SIDE = 4;
/** A file system's block. */
const BLOCK_BYTES = 4096;
const HOUR_MS = 3_600_000;
/** After an image we couldn't cut, a publisher is asked for single tiles for this long. */
const SINGLE_TILES_MS = 10 * 60_000;

// Only opt in for simple public XYZ responses. Unknown directives or a shorter
// lifetime mean no storage. Count time already spent in the publisher's CDN.
function originTime(headers: Headers, requested: number, maxAgeS: number): number {
  const match = /^public,\s*max-age=(\d+)$/i.exec(headers.get("cache-control") ?? "");
  const age = Number(headers.get("age") ?? 0);
  const date = Date.parse(headers.get("date") ?? "");
  if (
    !match ||
    Number(match[1]) < maxAgeS ||
    !Number.isSafeInteger(age) ||
    age < 0 ||
    !Number.isFinite(date)
  )
    return 0;
  return Math.min(date, requested - age * 1000);
}

const hostOf = ({ upstream }: ImagerySource) =>
  new URL(upstream.kind === "wms" ? upstream.url : upstream.template).host;

/** The servers that several sources come from. */
const SHARED_HOSTS = new Set(
  [...IMAGERY_SOURCES, ...HISTORIC_SOURCES].map(hostOf).filter((h, i, all) => all.indexOf(h) < i),
);

export class TileCache {
  private readonly opts: Required<TileCacheOptions>;
  /** By publisher group or host. */
  private readonly queues = new Map<string, PublisherQueue<WantedTile>>();
  /** Until when a publisher is asked for single tiles only, by source. */
  private readonly singleUntil = new Map<string, number>();
  private readonly tiles = new SharedWork<FetchResult>();
  private readonly stacks = new SharedWork<StackedResult>();
  private writes = 0;
  /**
   * Bytes on disk as of the last look at all files, plus every tile written since (also over
   * an older one, so it is never too low). Unknown until the first look.
   */
  private used = Infinity;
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
   * For `transparent`, ask a WMS for a PNG and clear any padding (even on a WMTS).
   * Cache the result apart from the unprocessed tile.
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
    const { maxZoom = z } = source;
    if (z > maxZoom) {
      const parts = 2 ** (z - maxZoom);
      const [px, py] = [Math.floor(x / parts), Math.floor(y / parts)];
      const whole = await this.get(source, maxZoom, px, py, transparent, signal);
      if (whole.status !== "ok") return whole;
      try {
        return { ...whole, tile: partOf(whole.tile, parts, x % parts, y % parts) };
      } catch (err) {
        console.warn(`imagery ${source.id} ${z}/${x}/${y}: ${(err as Error).message}`);
        return { status: "error" };
      }
    }
    const clear = transparent && (source.upstream.kind === "wms" || !!source.upstream.collar);
    const key = `${source.id}/${clear ? "t" : ""}${z}-${x}-${y}`;
    const maxAgeS = source.upstream.kind === "wmts" ? source.upstream.maxAgeS : undefined;
    const cached = await this.read(key);
    const ttl = Math.min(this.opts.ttlMs, (maxAgeS ?? Infinity) * 1000);
    if (cached && this.opts.now() - cached.mtimeMs < ttl) {
      return {
        status: "ok",
        tile: cached.tile,
        cached: true,
        expiresAt: maxAgeS === undefined ? undefined : cached.mtimeMs + ttl,
      };
    }
    const result = await this.tiles.join(key, signal, () =>
      this.want({ source, z, x, y, clear, key }),
    );
    if (!result) return { status: "busy" };
    // the publisher is busy or down: an outdated tile is better than none
    if (maxAgeS === undefined && result.status !== "ok" && cached)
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
    ground = false,
  ): Promise<StackedResult> {
    const ids = layers.map((l) => l.source.id).reverse();
    const key = `${ground ? "ground" : "stacked"}/${ids.join("+")}-${z}-${x}-${y}`;
    // A composite must never outlive a part with its own expiry.
    const ephemeral = layers.some(
      ({ source }) => source.upstream.kind === "wmts" && source.upstream.maxAgeS !== undefined,
    );
    const cached = ephemeral ? undefined : await this.read(key);
    if (cached && this.opts.now() - cached.mtimeMs < this.opts.ttlMs)
      return { status: "ok", tile: cached.tile, drawn: ids, complete: true };
    const result = await this.stacks.join(key, signal, () => {
      const gone = new AbortController();
      const leave = () => {
        gone.abort();
        return true;
      };
      return {
        result: this.stack(ephemeral ? undefined : key, layers, z, x, y, gone.signal, ground),
        leave,
      };
    });
    if (!result) return { status: "busy" };
    // outdated: served, but asked for again soon (as incomplete)
    if (cached && (result.status !== "ok" || !result.complete))
      return { status: "ok", tile: cached.tile, drawn: ids, complete: false };
    return result;
  }

  private async stack(
    key: string | undefined,
    layers: TileLayer[],
    z: number,
    x: number,
    y: number,
    signal: AbortSignal,
    ground: boolean,
  ): Promise<StackedResult> {
    const results = await Promise.all(
      layers.map((l) => this.get(l.source, z, x, y, l.transparent, signal)),
    );
    if (results.some((r) => r.status === "busy")) return { status: "busy" };
    const drawn: string[] = [];
    /** What shows, top first, and its tiles. */
    const images: Rgba[] = [];
    const tiles: ImageryTile[] = [];
    let covered = false;
    for (let i = layers.length - 1; i >= 0; i--) {
      const source = layers[i]?.source;
      const r = results[i];
      if (r?.status !== "ok" || !source) continue;
      try {
        const { tile } = r;
        if (covered) {
          // nothing below a JPEG shows: it has no transparent parts
        } else if (tile.contentType === "image/jpeg") {
          // A single photo on the satellite map stays as it is.
          if (ground || tiles.length > 0) {
            const image = decodeJpeg(tile.body, TILE_SIZE);
            if (image.width !== image.height || image.width % 2)
              throw new Error(`unexpected tile size ${image.width}×${image.height}`);
            images.push(image);
          }
          tiles.push(tile);
          covered = true;
        } else {
          const image = decodePng(tile.body, sideOf(source, z));
          if (!isEmpty(image)) {
            images.push(image);
            tiles.push(tile);
          }
        }
        drawn.push(source.id);
      } catch (err) {
        // A single photo may be in a format the browser can draw but the
        // reducer can't read (e.g. progressive JPEG). Keep the original.
        if (
          ground &&
          (layers.length === 1 || (!tiles.length && r.tile.contentType === "image/jpeg"))
        ) {
          drawn.push(source.id);
          tiles.push(r.tile);
          covered = true;
          continue;
        }
        console.warn(`imagery ${source.id} ${z}/${x}/${y}: ${(err as Error).message}`);
      }
    }
    if (drawn.length === 0) return { status: "error" };
    // an outdated part isn't kept either: it would stay for another TTL
    const complete =
      drawn.length === layers.length && results.every((r) => r.status === "ok" && !r.stale);
    // A ground tile uses the same upstream responses, queue, disk budget and
    // expiration as the photos. Only its first request needs to reduce them.
    const tile =
      ground && images.length
        ? {
            body: await groundColours(
              stacked(images),
              layers[0]?.source.maxZoom === MOSAIC_MAX_ZOOM,
            ),
            contentType: "image/png",
          }
        : tiles.length === 1 && tiles[0]
          ? tiles[0]
          : { body: encodePng(stacked(images)), contentType: "image/png" };
    if (complete && key) await this.store(key, EXT[tile.contentType] ?? "", tile.body);
    return { status: "ok", tile, drawn, complete };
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

  private queue(source: ImagerySource): PublisherQueue<WantedTile> {
    const { limits } = source;
    // by server, not by source: Italy's three years come from one
    const host = limits?.group ?? hostOf(source);
    let queue = this.queues.get(host);
    if (!queue) {
      const { ratePerSecond, burst } = this.opts;
      const concurrency = Math.min(this.opts.concurrency, limits?.concurrency ?? Infinity);
      queue = new PublisherQueue({
        ...this.opts,
        concurrency,
        // A small group spanning mirrors needs all three slots to load one view.
        perService:
          !limits?.group && SHARED_HOSTS.has(host) ? Math.max(1, concurrency - 2) : concurrency,
        ...(limits && {
          ratePerSecond: Math.min(ratePerSecond, limits.ratePerSecond),
          burst: Math.min(burst, limits.ratePerSecond * 4),
        }),
      });
      this.queues.set(host, queue);
    }
    return queue;
  }

  private want(wanted: Omit<WantedTile, "answer" | "leave">): Work<FetchResult> {
    let leave = () => false;
    const result = new Promise<FetchResult>((answer) => {
      const tile: WantedTile = { ...wanted, answer, leave };
      leave = () => tile.leave();
      void this.waitAndFetch(tile);
    });
    return { result, leave };
  }

  private async waitAndFetch(tile: WantedTile): Promise<void> {
    const queue = this.queue(tile.source);
    const { id } = tile.source;
    const turn = queue.wait(tile, id);
    tile.leave = turn.leave;
    // paused after failures: the source is down, not busy (a border tile shows the
    // neighbours' photos then)
    if (await turn.granted) await this.fetchAndStore(queue, tile);
    else tile.answer({ status: queue.paused(id) ? "error" : "busy" });
  }

  /** Asks the publisher for a tile, and for those waiting next to it in the same request. */
  private async fetchAndStore(queue: PublisherQueue<WantedTile>, tile: WantedTile): Promise<void> {
    const { source, z, clear } = tile;
    const { cols, rows, tiles } = this.takeBlock(queue, tile);
    const [{ x, y }] = tiles as [WantedTile];
    let ok = false;
    try {
      const maxAgeS = source.upstream.kind === "wmts" ? source.upstream.maxAgeS : undefined;
      const requested = this.opts.now();
      const response = await this.download(upstreamUrl(source, z, x, y, clear, cols, rows));
      let image = response?.tile;
      const since =
        maxAgeS !== undefined && response
          ? originTime(response.headers, requested, maxAgeS)
          : undefined;
      const expiresAt =
        maxAgeS === undefined
          ? undefined
          : (since ?? 0) + Math.min(this.opts.ttlMs, maxAgeS * 1000);
      if (image) image = trimTile(source, image, clear);
      ok = image !== undefined;
      const images = tiles.length === 1 ? [image] : this.cut(source, image, cols, rows);
      await Promise.all(
        tiles.map(async (t, i) => {
          const part = images?.[i];
          // a block that failed or can't be cut: each tile on its own
          if (!part && tiles.length > 1) return void this.waitAndFetch(t);
          if (!part) return t.answer({ status: "error" });
          // one that further zooms couldn't be cut from isn't kept: the next may be right again
          if (
            (expiresAt === undefined || expiresAt > this.opts.now()) &&
            (z !== source.maxZoom || canBeCut(source, part))
          )
            await this.store(t.key, EXT[part.contentType] ?? "", part.body, since);
          t.answer({ status: "ok", tile: part, cached: false, expiresAt });
        }),
      );
    } catch {
      for (const t of tiles) t.answer({ status: "error" });
    } finally {
      queue.done(ok, source.id);
    }
  }

  /** A tile whose turn it is, with those waiting next to it that its request can bring too. */
  private takeBlock(queue: PublisherQueue<WantedTile>, tile: WantedTile): Block {
    const { source, z, clear } = tile;
    let block: Block = { cols: 1, rows: 1, tiles: [tile] };
    const { blocksFrom = Infinity, gutter } = source.upstream.kind === "wms" ? source.upstream : {};
    if (
      clear ||
      gutter ||
      z < blocksFrom ||
      this.opts.now() < (this.singleUntil.get(source.id) ?? 0)
    )
      return block;
    queue.take((waiting, most) => {
      const near = waiting.filter((t) => t.source === source && t.z === z && !t.clear);
      block = largestBlock(tile, near, Math.min(most, BLOCK_TILES));
      return block.tiles;
    });
    return block;
  }

  private cut(
    source: ImagerySource,
    image: ImageryTile | undefined,
    cols: number,
    rows: number,
  ): ImageryTile[] | undefined {
    try {
      if (!image) throw new Error("no answer");
      return cutJpeg(image.body, cols, rows, TILE_SIZE).map((body) => ({ ...image, body }));
    } catch (err) {
      this.singleUntil.set(source.id, this.opts.now() + SINGLE_TILES_MS);
      console.warn(`imagery ${source.id}: single tiles for now (${(err as Error).message})`);
      return undefined;
    }
  }

  private async download(
    url: string,
  ): Promise<{ tile: ImageryTile; headers: Headers } | undefined> {
    try {
      const res = await this.opts.fetch(url, {
        headers: { "user-agent": this.opts.userAgent },
        signal: AbortSignal.timeout(20_000),
      });
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
      if (!res.ok || !EXT[contentType]) return undefined;
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length === 0 || body.length > 4 * 1024 * 1024) return undefined;
      // Poland's WMTS labels even its transparent coastal PNGs as JPEG. Keep their alpha
      // when stacking and choose the right extension for subsequent cache hits.
      const type = contentType === "image/jpeg" && isPng(body) ? "image/png" : contentType;
      return { tile: { body, contentType: type }, headers: res.headers };
    } catch {
      return undefined;
    }
  }

  private async store(key: string, ext: string, body: Buffer, since?: number): Promise<void> {
    const file = join(this.opts.dir, `${key}.${ext}`);
    mkdirSync(join(file, ".."), { recursive: true });
    const write = ++this.writes;
    // a name of its own: an abandoned stack may still be written when the next one is
    const tmp = `${file}.${process.pid}.${write}.tmp`;
    try {
      await writeFile(tmp, body);
      if (since !== undefined) await utimes(tmp, new Date(since), new Date(since));
      await rename(tmp, file);
      this.used += onDisk(body.length);
      // a tile stored before in another format would shadow this one
      for (const other of Object.values(EXT)) {
        if (other !== ext) await rm(join(this.opts.dir, `${key}.${other}`), { force: true });
      }
    } catch {
      await rm(tmp, { force: true });
    }
    if (write % 500 === 0 && this.used > this.opts.maxBytes) void this.prune();
  }

  /** Looks at all files, and deletes the oldest while the cache is over its size limit. */
  prune(): Promise<void> {
    this.pruning ??= this.doPrune().finally(() => {
      this.pruning = undefined;
    });
    return this.pruning;
  }

  private async doPrune(): Promise<void> {
    // Twice through the files instead of a list of them all, which can be a million: first how
    // much was written in which hour, then the oldest hours are deleted. (Tiles written
    // meanwhile add themselves to `used`.)
    this.used = 0;
    const perHour = new Map<number, number>();
    for await (const { size, hour } of this.files()) {
      this.used += size;
      perHour.set(hour, (perHour.get(hour) ?? 0) + size);
    }
    if (this.used <= this.opts.maxBytes) return;
    // prune to 90 % so we don't run again right after the next few writes
    let excess = this.used - this.opts.maxBytes * 0.9;
    let last = -Infinity;
    for (const [hour, size] of [...perHour].sort(([a], [b]) => a - b)) {
      if (excess <= 0) break;
      last = hour;
      excess -= size;
    }
    // of the last hour only as much as needed
    let keep = -excess;
    for await (const { path, size, hour } of this.files()) {
      if (hour > last) continue;
      if (hour === last && keep >= size) {
        keep -= size;
        continue;
      }
      await rm(path, { force: true });
      this.used -= size;
    }
  }

  /** Every file of the cache, one at a time. */
  private async *files(): AsyncGenerator<{ path: string; size: number; hour: number }> {
    const list = (dir: string) => opendir(dir).catch(() => []);
    for await (const { name: sub } of await list(this.opts.dir))
      for await (const { name } of await list(join(this.opts.dir, sub))) {
        const path = join(this.opts.dir, sub, name);
        const st = await stat(path).catch(() => undefined);
        if (st?.isFile())
          yield { path, size: onDisk(st.size), hour: Math.floor(st.mtimeMs / HOUR_MS) };
      }
  }
}

/** Trim the extra pixels requested around a tile and clear padding outside the survey. */
function trimTile(
  source: ImagerySource,
  tile: ImageryTile,
  clear: boolean,
): ImageryTile | undefined {
  const gutter = source.upstream.kind === "wms" ? (source.upstream.gutter ?? 0) : 0;
  const colour = clear && source.upstream.collar;
  if (!colour && !gutter) return tile;
  try {
    const size = TILE_SIZE + 2 * gutter;
    const image =
      tile.contentType === "image/jpeg" ? decodeJpeg(tile.body, size) : decodePng(tile.body, size);
    // Clear first so even a narrow strip at the tile edge can reach a solid square.
    const changed = colour && clearCollar(image, colour);
    if (!changed && !gutter) return tile;
    const pixels = gutter ? crop(image, gutter, gutter, TILE_SIZE) : image;
    return { body: encodePng(pixels), contentType: "image/png" };
  } catch (err) {
    console.warn(`imagery ${source.id}: ${(err as Error).message}`);
    return undefined;
  }
}

/** One of the `parts` × `parts` squares of a tile, as a smaller image of the same kind. */
function partOf(tile: ImageryTile, parts: number, x: number, y: number): ImageryTile {
  const side = TILE_SIZE / parts;
  if (tile.contentType === "image/jpeg") {
    const body = cutJpeg(tile.body, parts, parts, side)[y * parts + x];
    if (!body) throw new Error("no such part");
    return { ...tile, body };
  }
  const image = crop(decodePng(tile.body, TILE_SIZE), x * side, y * side, side);
  return { body: encodePng(image), contentType: "image/png" };
}

function canBeCut(source: ImagerySource, tile: ImageryTile): boolean {
  try {
    return Boolean(partOf(tile, 2, 0, 0));
  } catch (err) {
    console.warn(`imagery ${source.id}: a tile isn't kept (${(err as Error).message})`);
    return false;
  }
}

/** The width of a source's tiles (`partOf`). */
const sideOf = ({ maxZoom = Infinity }: ImagerySource, z: number) =>
  TILE_SIZE / 2 ** Math.max(0, z - maxZoom);

const isEmpty = ({ data }: Rgba) => {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return false;
  return true;
};

/** The images on top of each other (the first is the top one), in the size of the largest. */
function stacked(images: Rgba[]): Rgba {
  if (images.length === 1 && images[0]) return images[0];
  const side = Math.max(1, ...images.map((image) => image.width));
  const layers = images.map((image) => (image.width === side ? image : enlarge(image, side)));
  layers.push({ width: side, height: side, data: new Uint8Array(side * side * 4) });
  return stack(layers.reverse());
}

/** What a file takes up on the disk: whole blocks, so small tiles count too. */
const onDisk = (bytes: number) => Math.max(1, Math.ceil(bytes / BLOCK_BYTES)) * BLOCK_BYTES;

/** The largest rectangle of at most `most` tiles, all waiting, that has `tile` in it. */
function largestBlock(tile: WantedTile, waiting: WantedTile[], most: number): Block {
  const at = new Map([tile, ...waiting].map((t) => [`${t.x}/${t.y}`, t]));
  let best: Block = { cols: 1, rows: 1, tiles: [tile] };
  for (let cols = 1; cols <= BLOCK_SIDE; cols++)
    for (let rows = 1; rows <= BLOCK_SIDE && cols * rows <= most; rows++)
      for (let x = tile.x - cols + 1; x <= tile.x; x++)
        for (let y = tile.y - rows + 1; y <= tile.y; y++) {
          if (cols * rows <= best.tiles.length) continue;
          const tiles: WantedTile[] = [];
          for (let i = 0; i < cols * rows; i++) {
            const t = at.get(`${x + (i % cols)}/${y + Math.floor(i / cols)}`);
            if (!t) break;
            tiles.push(t);
          }
          if (tiles.length === cols * rows) best = { cols, rows, tiles };
        }
  return best;
}
