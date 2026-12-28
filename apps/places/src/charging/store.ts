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
import { createGunzip, gunzipSync } from "node:zlib";
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { type Feed as FeedState, feedOf, type PlacesFeedId } from "../feeds.ts";
import type { CityStates } from "./city-states.ts";
import { inTurn } from "./in-turn.ts";
import { sameOperator } from "./ocpdb.ts";
import { cellId, cellX, cellY, PackedLocations } from "./packed.ts";
import {
  BnetzaParser,
  DotNlParser,
  type FeedLocation,
  type OnLocation,
  type PieceParser,
  parseChargy,
} from "./parse.ts";

/**
 * Live charging data in memory, refreshed in the background. Each source's locations are packed
 * outside the JS heap (`PackedLocations`), searched by 0.05° cells.
 */

interface FeedFile {
  source: ChargeLocation["source"] & PlacesFeedId;
  url: string;
  /** The current file's address, when it changes with each release (read from `url`). */
  resolve?: (page: string) => string | undefined;
  /** Seconds between fetches (the feeds update every few minutes). */
  everyS: number;
}

/** A small file, parsed in one go. */
interface SmallFeed extends FeedFile {
  parse: (body: Buffer) => FeedLocation[];
}

/**
 * A big file, parsed piece by piece: neither the download nor the cached file has to be in
 * memory at once.
 */
interface BigFeed extends FeedFile {
  parser: (onLocation: OnLocation) => PieceParser;
  /** The file is gzipped; `parser` takes it unpacked. */
  gzip?: boolean;
}

type Feed = SmallFeed | BigFeed;

/** Pieces of a file read for a `parser`. */
const READ_CHUNK = 1 << 20;

export const FEEDS: Feed[] = [
  {
    source: "ndw",
    url: "https://opendata.ndw.nu/charging_point_locations.geojson.gz",
    // 5 MB gzipped, 37 MB of JSON: unpacked and parsed feature by feature as it arrives
    parser: (onLocation) => new DotNlParser(onLocation),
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
    parser: (onLocation) => new BnetzaParser(onLocation),
    everyS: 86_400,
  },
];

/** A location a search looks at, and its distance (in the search's unit). */
interface Found {
  locations: PackedLocations;
  row: number;
  d: number;
}

export class ChargingStore {
  private bySource = new Map<ChargeLocation["source"], PackedLocations>();
  private fetched: ChargingResponse["fetched"] = {};
  private etags = new Map<string, string>();
  /** The feeds this store polls itself (`start`), by source. */
  private readonly polled = new Map<string, FeedState>();

  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  /** Last good download per feed is kept here, so a restart (or a slow feed) isn't empty. */
  private readonly cacheDir: string | undefined;

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch, cacheDir?: string) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
  }

  feeds(): FeedState[] {
    return [...this.polled.values()];
  }

  private statusOf({ source }: Feed): FeedState {
    const known = this.polled.get(source);
    if (known) return known;
    const status = feedOf(source);
    this.polled.set(source, status);
    return status;
  }

  private noteNews(feed: Feed, at = Date.now()): void {
    const packed = this.bySource.get(feed.source);
    this.statusOf(feed).ok(packed?.added ?? 0, { at, dataAt: packed?.newest || undefined });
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
      const locations = new PackedLocations();
      if ("parser" in feed) {
        const parser = feed.parser((loc) => locations.add(loc));
        // a gzipped file is unpacked in one go here: zlib reads pieces only asynchronously. The
        // output buffer is one piece with room to spare (only the part used takes memory):
        // zlib's usual 16 kB pieces add up to the file a second time
        if (feed.gzip) parser.push(gunzipSync(readFileSync(file), { chunkSize: 64 << 20 }));
        else readInPieces(file, (piece) => parser.push(piece));
        parser.end();
      } else for (const loc of feed.parse(readFileSync(file))) locations.add(loc);
      if (!locations.added) return false;
      locations.seal();
      this.set(feed.source, locations, mtime);
      this.noteNews(feed, mtime.getTime());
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

  /** Replaces a source's locations. */
  set(
    source: ChargeLocation["source"],
    locations: PackedLocations | FeedLocation[],
    at = new Date(),
  ): void {
    this.bySource.set(source, Array.isArray(locations) ? PackedLocations.of(locations) : locations);
    this.fetched[source] = at.toISOString();
    if (source === "bnetza" || source === "ocpdb") this.hideRegisterDuplicates();
  }

  /** 1 for each register entry left out, by its number: a live feed has it. */
  private hidden = new Uint8Array(0);

  /** How many register entries are left out (for logs and tests). */
  get hiddenRegister(): number {
    return this.hidden.reduce((n, v) => n + v, 0);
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
  private hideRegisterDuplicates(): void {
    const register = this.bySource.get("bnetza");
    const live = this.bySource.get("ocpdb");
    this.hidden = new Uint8Array(register?.added ?? 0);
    if (!register || !live) return;
    for (const r of register.order) {
      const dc = register.dc(r);
      const lon = register.lon(r);
      const lat = register.lat(r);
      const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
      const ky = 110_540;
      const metres = (l: number) => Math.hypot((live.lon(l) - lon) * kx, (live.lat(l) - lat) * ky);
      const byId = register.evseIdsOf(r)?.map((id) => live.rowOfEvse(id));
      if (
        byId?.every((l) => l !== undefined && metres(l) <= 1000) &&
        (!dc || byId.some((l) => l !== undefined && live.dc(l)))
      ) {
        this.hidden[r] = 1;
        continue;
      }
      const near = (l: number) => {
        if (Math.abs(live.lat(l) - lat) * ky > 51 || (dc && !live.dc(l))) return false;
        const d = metres(l);
        return d <= 15 || (d <= 50 && sameOperator(register.operator(r), live.operator(l)));
      };
      const [padX, padY] = [51 / kx, 51 / ky];
      search: for (let x = cellX(lon - padX); x <= cellX(lon + padX); x++)
        for (let y = cellY(lat - padY); y <= cellY(lat + padY); y++)
          if (live.inCell(cellId(x, y)).some(near)) {
            this.hidden[r] = 1;
            break search;
          }
    }
  }

  private readonly cities = new Map<string, CityStates>();

  setCity(states: CityStates, at: Date): void {
    this.cities.set(states.source, states);
    this.fetched[states.source] = at.toISOString();
  }

  /** Forgets a source: its country is no longer on our map. */
  drop(source: ChargeLocation["source"]): void {
    this.cities.delete(source);
    this.bySource.delete(source);
    delete this.fetched[source];
  }

  /** A source's data changed in place (live states): now is its fetch time. */
  touch(source: ChargeLocation["source"], at = new Date()): void {
    this.fetched[source] = at.toISOString();
  }

  /** Only hide an INDIGO site if Eco-Movement has all its points nearby.
   * Keep the two inventories independent when either is requested alone. */
  private alsoInEcoMovement(sites: PackedLocations, row: number): boolean {
    const eco = this.bySource.get("ecomovement");
    if (!eco) return false;
    const lon = sites.lon(row);
    const lat = sites.lat(row);
    const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
    const ky = 110_540;
    const missing = new Set(sites.evseIdsOf(row));
    if (!missing.size) return false;
    for (let x = cellX(lon - 100 / kx); x <= cellX(lon + 100 / kx); x++)
      for (let y = cellY(lat - 100 / ky); y <= cellY(lat + 100 / ky); y++)
        for (const i of eco.inCell(cellId(x, y))) {
          if (Math.hypot((eco.lon(i) - lon) * kx, (eco.lat(i) - lat) * ky) > 100) continue;
          for (const id of eco.evseIdsOf(i) ?? []) missing.delete(id);
          if (!missing.size) return true;
        }
    return false;
  }

  /** Visits the locations in a cell from the publishers wanted (all when undefined). */
  private eachInCell(
    x: number,
    y: number,
    sources: ReadonlySet<string> | undefined,
    visit: (locations: PackedLocations, row: number) => void,
  ): void {
    const cell = cellId(x, y);
    for (const [source, locations] of this.bySource) {
      if (sources && !sources.has(source)) continue;
      for (const row of locations.inCell(cell)) {
        if (source === "bnetza" && this.hidden[row]) continue;
        if (
          source === "indigo" &&
          (!sources || sources.has("ecomovement")) &&
          this.alsoInEcoMovement(locations, row)
        )
          continue;
        visit(locations, row);
      }
    }
  }

  /** The answer as JSON: the locations are kept as JSON, so none is parsed for it. */
  private answer(found: Found[], sources?: ReadonlySet<string>): string {
    // Older clients and queries for a national source alone keep that source unchanged.
    const extra = new Map<PackedLocations, CityStates>();
    for (const city of this.cities.values()) {
      if (sources && !sources.has(city.source)) continue;
      const sites = this.bySource.get(city.source === "hamburg" ? "bnetza" : "irve");
      if (sites) extra.set(sites, city);
    }
    const locations = found
      .map(({ locations, row }) => {
        const text = locations.json(row);
        return extra.get(locations)?.supplement(locations, row, text) ?? text;
      })
      .join(",");
    return `{"locations":[${locations}],"fetched":${JSON.stringify(this.fetched)}}`;
  }

  /**
   * Locations in the box, at most `limit` (dense Dutch cities have thousands in a small box).
   * When capped, keep the nearest to `near` or the box centre. Only include sites with a
   * connector at least `minKw` fast and from the requested publishers (all when undefined).
   */
  inBbox(...query: Parameters<ChargingStore["inBboxJson"]>): ChargingResponse {
    return JSON.parse(this.inBboxJson(...query));
  }

  /** `inBbox` as JSON (a `ChargingResponse`). */
  inBboxJson(
    w: number,
    s: number,
    e: number,
    n: number,
    limit = 500,
    minKw = 0,
    sources?: ReadonlySet<string>,
    near?: readonly [number, number],
  ): string {
    const found: Found[] = [];
    const [cx, cy] = near ?? [(w + e) / 2, (s + n) / 2];
    const kx = Math.cos((cy * Math.PI) / 180);
    for (let x = cellX(w); x <= cellX(e); x++)
      for (let y = cellY(s); y <= cellY(n); y++)
        this.eachInCell(x, y, sources, (locations, row) => {
          const lon = locations.lon(row);
          const lat = locations.lat(row);
          if (lon < w || lon > e || lat < s || lat > n) return;
          if (minKw > 0 && locations.kw(row) < minKw) return;
          found.push({ locations, row, d: ((lon - cx) * kx) ** 2 + (lat - cy) ** 2 });
        });
    if (found.length > limit) found.sort((a, b) => a.d - b.d);
    return this.answer(found.slice(0, limit), sources);
  }

  /**
   * Chargers within `withinM` of a line (a stretch of a route), nearest to the line first:
   * one lookup instead of one bbox per few km. Only the grid cells near the line are read.
   */
  along(...query: Parameters<ChargingStore["alongJson"]>): ChargingResponse {
    return JSON.parse(this.alongJson(...query));
  }

  /** `along` as JSON (a `ChargingResponse`). */
  alongJson(
    line: Array<[number, number]>,
    withinM: number,
    minKw = 0,
    limit = 300,
    sources?: ReadonlySet<string>,
  ): string {
    const lat0 = ((line[0]?.[1] ?? 50) * Math.PI) / 180;
    const kx = 111_320 * Math.cos(lat0);
    const ky = 110_540;
    const padLon = withinM / kx;
    const padLat = withinM / ky;
    // Only segments whose padded box touches a charger's cell can be within range.
    // Keep occupied cells in first-visit order for distance ties, even on a loop.
    const cells = new Map<number, { inside: Found[]; segments: number[] }>();
    for (let i = 0; i < line.length; i++) {
      const a = line[i] as [number, number];
      const b = line[i + 1] ?? a;
      // Longitude padding can span the whole world near the poles.
      const west = cellX(Math.min(a[0], b[0]) - padLon);
      const east = cellX(Math.max(a[0], b[0]) + padLon);
      const south = cellY(Math.min(a[1], b[1]) - padLat);
      const north = cellY(Math.max(a[1], b[1]) + padLat);
      for (let x = west; x <= east; x++)
        for (let y = south; y <= north; y++) {
          const id = cellId(x, y);
          let cell = cells.get(id);
          if (!cell) {
            const inside: Found[] = [];
            this.eachInCell(x, y, sources, (locations, row) => {
              if (minKw > 0 && locations.kw(row) < minKw) return;
              inside.push({ locations, row, d: 0 });
            });
            cell = { inside, segments: [] };
            cells.set(id, cell);
          }
          if (cell.inside.length) cell.segments.push(i);
        }
    }
    // distance to the line in a local plane (metres), good enough for a few km
    const toLine = (lon: number, lat: number, segments: number[]) => {
      let best = Number.POSITIVE_INFINITY;
      for (const i of segments) {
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
    const found: Found[] = [];
    for (const { inside, segments } of cells.values())
      for (const f of inside) {
        f.d = toLine(f.locations.lon(f.row), f.locations.lat(f.row), segments);
        if (f.d <= withinM) found.push(f);
      }
    found.sort((a, b) => a.d - b.d);
    return this.answer(found.slice(0, limit), sources);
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
      this.noteNews(feed);
      return;
    }
    if (!res.ok) throw new Error(`${feed.source}: HTTP ${res.status}`);
    const file = this.cacheFile(feed);
    const locations = new PackedLocations();
    let saved = false;
    // the cache is a convenience: a read-only or full disk must not cost the fresh data
    if ("parser" in feed) {
      // parsed as it arrives and written to the cache next to it; kept only if it parses
      const parser = feed.parser((loc) => locations.add(loc));
      const part = file ? CachePart.open(file) : undefined;
      try {
        const body = res.body ?? [];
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
        parser.end();
        if (!locations.added) throw new Error(`${feed.source}: no locations parsed`);
      } catch (err) {
        part?.discard();
        throw err;
      }
      locations.seal();
      this.set(feed.source, locations);
      saved = part?.commit() ?? false;
    } else {
      const body = Buffer.from(await res.arrayBuffer());
      for (const loc of feed.parse(body)) locations.add(loc);
      if (!locations.added) throw new Error(`${feed.source}: no locations parsed`);
      locations.seal();
      this.set(feed.source, locations);
      const part = file ? CachePart.open(file) : undefined;
      part?.write(body);
      saved = part?.commit() ?? false;
    }
    this.noteNews(feed);
    const newTag = res.headers.get("etag");
    if (newTag) this.etags.set(url, newTag);
    if (file && saved) this.saveEtag(file, url, newTag);
  }

  /**
   * Polls every feed on its own schedule; errors keep the previous data. One download at a time:
   * two big files parsed at once add up at the start of the service, when all are due.
   */
  start(feeds = FEEDS): void {
    // all of them at once: one missing from /v1/sources counts as switched off
    for (const feed of feeds) this.statusOf(feed);
    for (const feed of feeds) {
      const log = (msg: string) =>
        console.log(`${new Date().toISOString()} charging ${feed.source}: ${msg}`);
      const count = () => this.bySource.get(feed.source)?.added ?? 0;
      if (this.loadCached(feed)) log(`${count()} locations from cache`);
      let waiting = false;
      const run = () => {
        // a slow server holds up the others: no second turn in the queue meanwhile
        if (waiting) return;
        waiting = true;
        void inTurn(() => this.statusOf(feed).watch(() => this.refresh(feed)))
          .then(() => log(`${count()} locations`))
          .catch((err: unknown) =>
            console.warn(
              `${new Date().toISOString()} charging ${feed.source} failed: ${String(err)}`,
            ),
          )
          .finally(() => {
            waiting = false;
          });
      };
      run();
      setInterval(run, feed.everyS * 1000).unref();
    }
  }
}

/** Reads a file in pieces of 1 MB; each is only valid during its call. */
export function readInPieces(file: string, onPiece: (piece: Buffer) => void): void {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(READ_CHUNK);
    for (;;) {
      const n = readSync(fd, buf, 0, READ_CHUNK, null);
      if (n === 0) break;
      onPiece(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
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
