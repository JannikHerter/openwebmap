import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { parseChargy, parseDotNl } from "./parse.ts";

/**
 * Live charging data in memory, refreshed in the background (feeds are small: NL ~5 MB gz,
 * LU ~0.7 MB). Lookups by bbox use a 0.05° grid.
 */

const CELL = 0.05;
const cellKey = (lon: number, lat: number) => `${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`;

interface Feed {
  source: ChargeLocation["source"];
  url: string;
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

  /** Loads the last saved download (up to a day old); its age shows as "checked … ago". */
  loadCached(feed: Feed, maxAgeMs = 86_400_000): boolean {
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

  inBbox(w: number, s: number, e: number, n: number, limit = 500): ChargingResponse {
    const out: ChargeLocation[] = [];
    for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL) && out.length < limit; x++)
      for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL) && out.length < limit; y++)
        for (const loc of this.grid.get(`${x}:${y}`) ?? []) {
          const [lon, lat] = loc.lngLat;
          if (lon >= w && lon <= e && lat >= s && lat <= n) out.push(loc);
          if (out.length >= limit) break;
        }
    return { locations: out, fetched: { ...this.fetched } };
  }

  async refresh(feed: Feed): Promise<void> {
    const headers: Record<string, string> = { "user-agent": this.userAgent };
    const etag = this.etags.get(feed.url);
    if (etag) headers["if-none-match"] = etag;
    // the NL file is ~5 MB; give slow moments of the upstream server some room
    const res = await this.fetchImpl(feed.url, { headers, signal: AbortSignal.timeout(240_000) });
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
    if (newTag) this.etags.set(feed.url, newTag);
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
