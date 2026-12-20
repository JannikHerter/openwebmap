import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { sameOperator } from "./ocpdb.ts";
import {
  BnetzaParser,
  DotNlParser,
  type FeedLocation,
  parseBnetzaBytes,
  parseChargy,
  parseDotNlGzip,
} from "./parse.ts";

/**
 * Live charging data in memory, refreshed in the background (feeds are small: NL ~5 MB gz,
 * LU ~0.7 MB). Lookups by bbox use a 0.05° grid.
 */

const CELL = 0.05;
const cellKey = (lon: number, lat: number) => `${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`;

interface Feed {
  source: ChargeLocation["source"];
  url: string;
  /** The current file's address, when it changes with each release (read from `url`). */
  resolve?: (page: string) => string | undefined;
  parse: (body: Buffer) => FeedLocation[];
  /**
   * For big files: the same parse, fed piece by piece, so neither the download nor the cached
   * file has to be in memory at once. `known`: the source's locations so far.
   */
  parser?: (known: FeedLocation[]) => { push(chunk: Uint8Array): void; end(): FeedLocation[] };
  /** The file is gzipped, and `parser` takes it unpacked (`parse` as it is). */
  gzip?: boolean;
  /** Seconds between fetches (the feeds update every few minutes). */
  everyS: number;
}

/** Pieces of a file read for a `parser`. */
const READ_CHUNK = 1 << 20;

export const FEEDS: Feed[] = [
  {
    source: "ndw",
    url: "https://opendata.ndw.nu/charging_point_locations.geojson.gz",
    // 5 MB gzipped, 37 MB of JSON: unpacked and parsed feature by feature as it arrives
    parse: (body) => parseDotNlGzip(body),
    parser: (known) => new DotNlParser(known),
    gzip: true,
    everyS: 300,
  },
  {
    source: "chargy",
    // the key is part of the public resource URL on data.public.lu (dataset "Bornes de
    // chargement publiques pour voitures électriques", CC0)
    url: "https://my.chargy.lu/b2bev-external-services/resources/kml?API-KEY=486ac6e4-93b8-4369-9c6a-28f7c4e1a81f",
    parse: (body) => parseChargy(body.toString("utf8")),
    everyS: 300,
  },
  {
    // Germany: the Bundesnetzagentur's register (CC BY 4.0), ~120k charge points, updated
    // every few weeks under a new file name, which the register's page links to
    source: "bnetza",
    url: "https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/Ladesaeulenkarte/start.html",
    resolve: (page) =>
      /https:\/\/data\.bundesnetzagentur\.de\/[^"]*Ladesaeulenregister[^"]*\.csv/.exec(page)?.[0],
    parse: (body) => parseBnetzaBytes(body),
    parser: () => new BnetzaParser(),
    everyS: 86_400,
  },
];

type Source = ChargeLocation["source"];
type Grid = Map<string, FeedLocation[]>;
type PointLookup = Pick<ReadonlyMap<string, FeedLocation>, "get">;

export class ChargingStore {
  private bySource = new Map<Source, FeedLocation[]>();
  /** Use the live feed's existing charge point index when matching register entries. */
  private liveEvses: PointLookup | undefined;
  private grids = new Map<Source, Grid>();
  private fetched: ChargingResponse["fetched"] = {};
  private etags = new Map<string, string>();

  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  /** Last good download per feed is kept here, so a restart (or a slow feed) isn't empty. */
  private readonly cacheDir: string | undefined;

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch, cacheDir?: string) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
  }

  private cacheFile(feed: Feed): string | undefined {
    return this.cacheDir ? join(this.cacheDir, `charging-${feed.source}.bin`) : undefined;
  }

  /** Loads the last saved download (up to a day old, the register a month); its age shows. */
  loadCached(feed: Feed, maxAgeMs = feed.everyS >= 86_400 ? 30 * 86_400_000 : 86_400_000): boolean {
    const file = this.cacheFile(feed);
    if (!file || !existsSync(file)) return false;
    const mtime = statSync(file).mtime;
    if (Date.now() - mtime.getTime() > maxAgeMs) return false;
    try {
      // a gzipped file is unpacked in one go here: zlib reads pieces only asynchronously
      const locations =
        feed.parser && !feed.gzip
          ? readInPieces(file, feed.parser([]))
          : feed.parse(readFileSync(file));
      if (!locations.length) return false;
      this.set(feed.source, locations, mtime);
      this.loadEtag(file);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The saved download's address and ETag, next to it: after a restart an unchanged file isn't
   * downloaded and parsed again (the German register: 60 MB, ~85 MB of heap while parsed).
   */
  private loadEtag(file: string): void {
    if (!existsSync(`${file}.etag`)) return;
    const [url, etag] = readFileSync(`${file}.etag`, "utf8").split("\n");
    if (url && etag) this.etags.set(url, etag);
  }

  private saveEtag(file: string, url: string, etag: string | null): void {
    try {
      if (etag) writeFileSync(`${file}.etag`, `${url}\n${etag}`);
      else rmSync(`${file}.etag`, { force: true });
    } catch {
      // without it the next start downloads the file again
    }
  }

  /**
   * Replaces a source's locations. `evseIds`: the charge points a live source covers, with
   * their location, for `registerDuplicates`.
   */
  set(
    source: ChargeLocation["source"],
    locations: FeedLocation[],
    at = new Date(),
    evseIds?: PointLookup,
  ): void {
    this.bySource.set(source, locations);
    if (source === "ocpdb") this.liveEvses = evseIds;
    this.fetched[source] = at.toISOString();
    if (source === "bnetza" || source === "ocpdb") this.hidden = this.registerDuplicates();
    this.index(source, locations);
    // Only the German register depends on another feed. A Swiss status update
    // should never have to visit the hundreds of thousands of other locations.
    const register = this.bySource.get("bnetza");
    if (source === "ocpdb" && register) this.index("bnetza", register);
  }

  private index(source: Source, locations: FeedLocation[]): void {
    const grid: Grid = new Map();
    for (const loc of locations) {
      if (this.hidden.has(loc)) continue;
      const key = cellKey(loc.lngLat[0], loc.lngLat[1]);
      const cell = grid.get(key);
      if (cell) cell.push(loc);
      else grid.set(key, [loc]);
    }
    this.grids.set(source, grid);
  }

  /** Preserve the previous cell then source order, including ties at the result limit. */
  private visible(sources?: ReadonlySet<string>): Grid[] {
    const grids: Grid[] = [];
    for (const [source, grid] of this.grids) if (!sources || sources.has(source)) grids.push(grid);
    return grids;
  }

  /** Register entries left out: a live feed has them. */
  private hidden = new Set<FeedLocation>();

  /** How many register entries are left out (for logs and tests). */
  get hiddenRegister(): number {
    return this.hidden.size;
  }

  /**
   * German register entries (bnetza) that the live feed (ocpdb) has too, so a site isn't
   * listed twice and its card shows the live one: all of its charge point ids are at live
   * locations within 1 km, or a live location is within 50 m under the same operator, or
   * within 15 m at all (the
   * feeds often name a roaming network or brand instead: "Ladenetz", "Aral pulse"). Only a
   * third of the register's points carry an id, so position decides most of them; a register
   * entry with DC charging isn't hidden behind live locations without it (a fast charger next
   * to another operator's AC one, or a feed that lists the register's CCS points as AC).
   */
  private registerDuplicates(): Set<FeedLocation> {
    const out = new Set<FeedLocation>();
    const register = this.bySource.get("bnetza");
    const live = this.bySource.get("ocpdb");
    if (!register?.length || !live?.length) return out;
    const ids = this.liveEvses;
    const FINE = 0.001; // ~110 m north–south, ~70 m east–west: neighbours cover 50 m
    const key = (x: number, y: number) => `${x}:${y}`;
    const fine = new Map<string, FeedLocation[]>();
    for (const l of live) {
      const k = key(Math.floor(l.lngLat[0] / FINE), Math.floor(l.lngLat[1] / FINE));
      const cell = fine.get(k);
      if (cell) cell.push(l);
      else fine.set(k, [l]);
    }
    for (const r of register) {
      const dc = r.connectors.some((c) => c.dc);
      const [lon, lat] = r.lngLat;
      const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
      const metres = (l: FeedLocation) =>
        Math.hypot((l.lngLat[0] - lon) * kx, (l.lngLat[1] - lat) * 110_540);
      const byId = ids && r.evseIds?.split(",").map((id) => ids.get(id));
      if (
        byId?.every((l) => l && metres(l) <= 1000) &&
        (!dc || byId.some((l) => l?.connectors.some((c) => c.dc)))
      ) {
        out.add(r);
        continue;
      }
      const x0 = Math.floor(lon / FINE);
      const y0 = Math.floor(lat / FINE);
      search: for (let x = x0 - 1; x <= x0 + 1; x++)
        for (let y = y0 - 1; y <= y0 + 1; y++)
          for (const l of fine.get(key(x, y)) ?? []) {
            if (dc && !l.connectors.some((c) => c.dc)) continue;
            const d = metres(l);
            if (d <= 15 || (d <= 50 && sameOperator(r.operator, l.operator))) {
              out.add(r);
              break search;
            }
          }
    }
    return out;
  }

  /** A source's data changed in place (live states): now is its fetch time. */
  touch(source: ChargeLocation["source"], at = new Date()): void {
    this.fetched[source] = at.toISOString();
  }

  /**
   * Locations in the box, nearest to its centre first, at most `limit` (dense Dutch cities
   * have thousands in a small box). `minKw`: only those with a connector at least this fast;
   * `sources`: only these publishers' (all when undefined).
   */
  inBbox(
    w: number,
    s: number,
    e: number,
    n: number,
    limit = 500,
    minKw = 0,
    sources?: ReadonlySet<string>,
  ): ChargingResponse {
    const found: Array<{ loc: FeedLocation; d: number }> = [];
    const grids = this.visible(sources);
    const cx = (w + e) / 2;
    const cy = (s + n) / 2;
    const kx = Math.cos((cy * Math.PI) / 180);
    for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++)
      for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++) {
        const cell = `${x}:${y}`;
        for (const grid of grids)
          for (const loc of grid.get(cell) ?? []) {
            const [lon, lat] = loc.lngLat;
            if (lon < w || lon > e || lat < s || lat > n) continue;
            if (minKw > 0 && !loc.connectors.some((c) => c.powerKw >= minKw)) continue;
            found.push({ loc, d: ((lon - cx) * kx) ** 2 + (lat - cy) ** 2 });
          }
      }
    if (found.length > limit) found.sort((a, b) => a.d - b.d);
    return {
      locations: found.slice(0, limit).map((f) => publicLocation(f.loc)),
      fetched: { ...this.fetched },
    };
  }

  /**
   * Chargers within `withinM` of a line (a stretch of a route), nearest to the line first:
   * one lookup instead of one bbox per few km. Only the grid cells near the line are read.
   */
  along(
    line: Array<[number, number]>,
    withinM: number,
    minKw = 0,
    limit = 300,
    sources?: ReadonlySet<string>,
  ): ChargingResponse {
    const lat0 = ((line[0]?.[1] ?? 50) * Math.PI) / 180;
    const kx = 111_320 * Math.cos(lat0);
    const ky = 110_540;
    const padLon = withinM / kx;
    const padLat = withinM / ky;
    const cells = new Set<string>();
    for (let i = 0; i < line.length; i++) {
      const a = line[i] as [number, number];
      const b = line[i + 1] ?? a;
      for (
        let x = Math.floor((Math.min(a[0], b[0]) - padLon) / CELL);
        x <= Math.floor((Math.max(a[0], b[0]) + padLon) / CELL);
        x++
      )
        for (
          let y = Math.floor((Math.min(a[1], b[1]) - padLat) / CELL);
          y <= Math.floor((Math.max(a[1], b[1]) + padLat) / CELL);
          y++
        )
          cells.add(`${x}:${y}`);
    }
    // distance to the line in a local plane (metres), good enough for a few km
    const toLine = ([lon, lat]: [number, number]) => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < line.length; i++) {
        const a = line[i] as [number, number];
        const b = line[i + 1] ?? a;
        const ax = (a[0] - lon) * kx;
        const ay = (a[1] - lat) * ky;
        const dx = (b[0] - a[0]) * kx;
        const dy = (b[1] - a[1]) * ky;
        const len = dx * dx + dy * dy;
        const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
      return best;
    };
    const found: Array<{ loc: FeedLocation; d: number }> = [];
    const grids = this.visible(sources);
    for (const cell of cells)
      for (const grid of grids)
        for (const loc of grid.get(cell) ?? []) {
          if (minKw > 0 && !loc.connectors.some((c) => c.powerKw >= minKw)) continue;
          const d = toLine(loc.lngLat);
          if (d <= withinM) found.push({ loc, d });
        }
    found.sort((a, b) => a.d - b.d);
    return {
      locations: found.slice(0, limit).map((f) => publicLocation(f.loc)),
      fetched: { ...this.fetched },
    };
  }

  async refresh(feed: Feed): Promise<void> {
    const headers: Record<string, string> = { "user-agent": this.userAgent };
    let url = feed.url;
    if (feed.resolve) {
      const page = await this.fetchImpl(feed.url, { headers, signal: AbortSignal.timeout(60_000) });
      if (!page.ok) throw new Error(`${feed.source}: page HTTP ${page.status}`);
      const found = feed.resolve(await page.text());
      if (!found) throw new Error(`${feed.source}: no download link on the page`);
      url = found;
    }
    const etag = this.etags.get(url);
    if (etag) headers["if-none-match"] = etag;
    // the NL file is ~5 MB, the German register ~60 MB; give slow moments some room
    const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(240_000) });
    if (res.status === 304) {
      this.fetched[feed.source] = new Date().toISOString();
      return;
    }
    if (!res.ok) throw new Error(`${feed.source}: HTTP ${res.status}`);
    const file = this.cacheFile(feed);
    let saved = false;
    // the cache is a convenience: a read-only or full disk must not cost the fresh data
    if (feed.parser && res.body) {
      // parsed as it arrives and written to the cache next to it; kept only if it parses
      const parser = feed.parser(this.bySource.get(feed.source) ?? []);
      const part = file ? CachePart.open(file) : undefined;
      let locations: FeedLocation[];
      try {
        const body = res.body;
        const download = async function* () {
          for await (const chunk of body) {
            part?.write(chunk);
            yield chunk;
          }
        };
        const parse = async (chunks: AsyncIterable<Uint8Array>) => {
          for await (const chunk of chunks) parser.push(chunk);
        };
        if (feed.gzip) await pipeline(download, createGunzip(), parse);
        else await parse(download());
        locations = parser.end();
        if (!locations.length) throw new Error(`${feed.source}: no locations parsed`);
      } catch (err) {
        part?.discard();
        throw err;
      }
      this.set(feed.source, locations);
      saved = part?.commit() ?? false;
    } else {
      const body = Buffer.from(await res.arrayBuffer());
      const locations = feed.parse(body);
      if (!locations.length) throw new Error(`${feed.source}: no locations parsed`);
      this.set(feed.source, locations);
      const part = file ? CachePart.open(file) : undefined;
      part?.write(body);
      saved = part?.commit() ?? false;
    }
    const newTag = res.headers.get("etag");
    if (newTag) this.etags.set(url, newTag);
    if (file && saved) this.saveEtag(file, url, newTag);
  }

  /** Polls every feed on its own schedule; errors keep the previous data. */
  start(feeds = FEEDS): void {
    for (const feed of feeds) {
      if (this.loadCached(feed))
        console.log(
          `${new Date().toISOString()} charging ${feed.source}: ${this.bySource.get(feed.source)?.length ?? 0} locations from cache`,
        );
      const run = () =>
        this.refresh(feed)
          .then(() =>
            console.log(
              `${new Date().toISOString()} charging ${feed.source}: ${this.bySource.get(feed.source)?.length ?? 0} locations`,
            ),
          )
          .catch((err: unknown) =>
            console.warn(
              `${new Date().toISOString()} charging ${feed.source} failed: ${String(err)}`,
            ),
          );
      void run();
      setInterval(run, feed.everyS * 1000).unref();
    }
  }
}

/** A location without the store's own fields. */
function publicLocation(loc: FeedLocation): ChargeLocation {
  if (loc.evseIds === undefined) return loc;
  const { evseIds: _evseIds, ...rest } = loc;
  return rest;
}

/** Feeds a file to a parser in pieces of 1 MB. */
function readInPieces(
  file: string,
  parser: { push(chunk: Uint8Array): void; end(): FeedLocation[] },
): FeedLocation[] {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(READ_CHUNK);
    for (;;) {
      const n = readSync(fd, buf, 0, READ_CHUNK, null);
      if (n === 0) break;
      parser.push(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return parser.end();
}

/**
 * A download on its way into the cache: written to `<file>.part`, renamed over `<file>` when
 * complete. Any write error (read-only directory, full disk) just ends the caching for this
 * download — the `.part` file is removed and the data is used anyway.
 */
class CachePart {
  private fd: number | undefined;
  private readonly file: string;

  private constructor(file: string, fd: number) {
    this.file = file;
    this.fd = fd;
  }

  static open(file: string): CachePart | undefined {
    try {
      return new CachePart(file, openSync(`${file}.part`, "w"));
    } catch {
      return undefined;
    }
  }

  write(chunk: Uint8Array): void {
    if (this.fd === undefined) return;
    try {
      for (let off = 0; off < chunk.length; )
        off += writeSync(this.fd, chunk, off, chunk.length - off);
    } catch {
      this.discard();
    }
  }

  /** Whether the download is the cached file now. */
  commit(): boolean {
    if (this.fd === undefined) return false;
    try {
      closeSync(this.fd);
      this.fd = undefined;
      renameSync(`${this.file}.part`, this.file);
      return true;
    } catch {
      this.discard();
      return false;
    }
  }

  discard(): void {
    try {
      if (this.fd !== undefined) closeSync(this.fd);
    } catch {
      // closing failed: nothing more to do with it
    }
    this.fd = undefined;
    try {
      rmSync(`${this.file}.part`, { force: true });
    } catch {
      // a directory we can't write to has no .part file either
    }
  }
}
