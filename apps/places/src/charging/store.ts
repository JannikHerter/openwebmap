import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { parseBnetza, parseChargy, parseDotNl } from "./parse.ts";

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
  parse: (body: Buffer) => ChargeLocation[];
  /** Seconds between fetches (the feeds update every few minutes). */
  everyS: number;
}

export const FEEDS: Feed[] = [
  {
    source: "ndw",
    url: "https://opendata.ndw.nu/charging_point_locations.geojson.gz",
    parse: (body) => parseDotNl(JSON.parse(gunzipSync(body).toString("utf8"))),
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
    parse: (body) => parseBnetza(new TextDecoder("latin1").decode(body)),
    everyS: 86_400,
  },
];

export class ChargingStore {
  private bySource = new Map<ChargeLocation["source"], ChargeLocation[]>();
  private grid = new Map<string, ChargeLocation[]>();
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
      const locations = feed.parse(readFileSync(file));
      if (!locations.length) return false;
      this.set(feed.source, locations, mtime);
      return true;
    } catch {
      return false;
    }
  }

  set(source: ChargeLocation["source"], locations: ChargeLocation[], at = new Date()): void {
    this.bySource.set(source, locations);
    this.fetched[source] = at.toISOString();
    this.grid = new Map();
    for (const list of this.bySource.values())
      for (const loc of list) {
        const key = cellKey(loc.lngLat[0], loc.lngLat[1]);
        const cell = this.grid.get(key);
        if (cell) cell.push(loc);
        else this.grid.set(key, [loc]);
      }
  }

  /**
   * Locations in the box, nearest to its centre first, at most `limit` (dense Dutch cities
   * have thousands in a small box). `minKw`: only those with a connector at least this fast.
   */
  inBbox(w: number, s: number, e: number, n: number, limit = 500, minKw = 0): ChargingResponse {
    const found: Array<{ loc: ChargeLocation; d: number }> = [];
    const cx = (w + e) / 2;
    const cy = (s + n) / 2;
    const kx = Math.cos((cy * Math.PI) / 180);
    for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++)
      for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++)
        for (const loc of this.grid.get(`${x}:${y}`) ?? []) {
          const [lon, lat] = loc.lngLat;
          if (lon < w || lon > e || lat < s || lat > n) continue;
          if (minKw > 0 && !loc.connectors.some((c) => c.powerKw >= minKw)) continue;
          found.push({ loc, d: ((lon - cx) * kx) ** 2 + (lat - cy) ** 2 });
        }
    if (found.length > limit) found.sort((a, b) => a.d - b.d);
    return { locations: found.slice(0, limit).map((f) => f.loc), fetched: { ...this.fetched } };
  }

  /**
   * Chargers within `withinM` of a line (a stretch of a route), nearest to the line first:
   * one lookup instead of one bbox per few km. Only the grid cells near the line are read.
   */
  along(line: Array<[number, number]>, withinM: number, minKw = 0, limit = 300): ChargingResponse {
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
    const found: Array<{ loc: ChargeLocation; d: number }> = [];
    for (const cell of cells)
      for (const loc of this.grid.get(cell) ?? []) {
        if (minKw > 0 && !loc.connectors.some((c) => c.powerKw >= minKw)) continue;
        const d = toLine(loc.lngLat);
        if (d <= withinM) found.push({ loc, d });
      }
    found.sort((a, b) => a.d - b.d);
    return { locations: found.slice(0, limit).map((f) => f.loc), fetched: { ...this.fetched } };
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
    const body = Buffer.from(await res.arrayBuffer());
    const locations = feed.parse(body);
    if (!locations.length) throw new Error(`${feed.source}: no locations parsed`);
    this.set(feed.source, locations);
    const file = this.cacheFile(feed);
    if (file) {
      writeFileSync(`${file}.part`, body);
      renameSync(`${file}.part`, file);
    }
    const newTag = res.headers.get("etag");
    if (newTag) this.etags.set(url, newTag);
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
