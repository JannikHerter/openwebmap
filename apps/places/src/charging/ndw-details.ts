import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { feedOf } from "../feeds.ts";
import { type OcpiDetails, ocpiDetails, type SiteDetails } from "./details.ts";
import { inTurn } from "./in-turn.ts";
import { type FeedLocation, JsonArrayItems, type PieceParser } from "./parse.ts";

/**
 * Payment, access and hours of the Dutch charging sites. NDW's GeoJSON, which we read every five minutes
 * for the counts, doesn't have them; its OCPI file (same sites, CC0) does. That one is 17 MB, 190 MB
 * unpacked, so it is read once a day, and only the few words we show are kept.
 */
export const NDW_OCPI_URL = "https://opendata.ndw.nu/charging_point_locations_ocpi.json.gz";

const EVERY_MS = 86_400_000;
/** A failed download is tried again after this. */
const RETRY_MS = 3_600_000;
/** Saved details are used after a restart for this long: hours and card readers rarely change. */
const CACHE_MAX_AGE_MS = 30 * 86_400_000;

type NdwLocation = OcpiDetails & { id?: string; country_code?: string; party_id?: string };

/** The OCPI file, a list of locations: calls `onDetails` for each that says something, piece by piece. */
export class NdwDetailsParser implements PieceParser {
  /** Locations read. */
  read = 0;
  private readonly items: JsonArrayItems;

  constructor(onDetails: (id: string, details: SiteDetails) => void) {
    this.items = new JsonArrayItems("items", (text) => {
      this.read++;
      const loc = JSON.parse(text) as NdwLocation;
      const details = ocpiDetails(loc);
      // the GeoJSON's id of the same site (all 76,046 on 2026-12-25)
      if (Object.keys(details).length)
        // (in one piece: V8 would keep the parts and how they are put together)
        onDetails(
          Buffer.from(`ndw:${loc.country_code}-${loc.party_id}-${loc.id}`).toString(),
          details,
        );
    });
    // the reader looks for a list in an object
    this.items.push(Buffer.from('{"items":'));
  }

  push(chunk: Uint8Array): void {
    this.items.push(chunk);
  }

  end(): void {
    this.items.push(Buffer.from("}"));
    this.items.end();
  }
}

export class NdwDetails {
  private byId = new Map<string, SiteDetails>();
  /** When to download them again (ms). */
  private due = 0;
  private readonly status = feedOf("ndw-details");
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch, cacheDir?: string) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
  }

  get size(): number {
    return this.byId.size;
  }

  /** Adds what is known about a site to it. */
  addTo(loc: FeedLocation): void {
    Object.assign(loc, this.byId.get(loc.id));
  }

  /** Thousands of sites say the same: they share one object. */
  private static shared() {
    const seen = new Map<string, SiteDetails>();
    return (details: SiteDetails): SiteDetails => {
      const key = JSON.stringify(details);
      const known = seen.get(key);
      if (!known) seen.set(key, details);
      return known ?? details;
    };
  }

  async refresh(): Promise<void> {
    const res = await this.fetchImpl(NDW_OCPI_URL, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok || !res.body) throw new Error(`ndw-details: HTTP ${res.status}`);
    const found = new Map<string, SiteDetails>();
    const share = NdwDetails.shared();
    const parser = new NdwDetailsParser((id, details) => found.set(id, share(details)));
    await pipeline(res.body, createGunzip(), async (chunks: AsyncIterable<Uint8Array>) => {
      for await (const chunk of chunks) parser.push(chunk);
    });
    parser.end();
    if (!found.size) throw new Error(`ndw-details: nothing in ${parser.read} locations`);
    this.byId = found;
    this.status.ok(found.size);
    this.save();
  }

  private file(): string | undefined {
    return this.cacheDir ? join(this.cacheDir, "charging-ndw-details.json") : undefined;
  }

  private save(): void {
    const file = this.file();
    if (!file) return;
    try {
      writeFileSync(`${file}.part`, JSON.stringify([...this.byId]));
      renameSync(`${file}.part`, file);
    } catch {
      // the cache is a convenience: a read-only or full disk mustn't cost the fresh data
    }
  }

  loadCached(): boolean {
    const file = this.file();
    if (!file || !existsSync(file)) return false;
    try {
      const at = statSync(file).mtimeMs;
      if (Date.now() - at > CACHE_MAX_AGE_MS) return false;
      const share = NdwDetails.shared();
      const saved = JSON.parse(readFileSync(file, "utf8")) as Array<[string, SiteDetails]>;
      this.byId = new Map(saved.map(([id, details]) => [id, share(details)]));
      this.due = at + EVERY_MS;
      this.status.ok(this.byId.size, { at });
      return true;
    } catch {
      return false;
    }
  }

  feeds() {
    return [this.status];
  }

  /** Call it before the store's `start`: the saved details are there when the store reads its files. */
  start(): void {
    const log = (msg: string) =>
      console.log(`${new Date().toISOString()} charging ndw-details: ${msg}`);
    if (this.loadCached()) log(`${this.size} sites from cache`);
    const run = () => {
      if (Date.now() < this.due) return;
      this.due = Date.now() + EVERY_MS;
      void inTurn(() => this.status.watch(() => this.refresh()))
        .then(() => log(`${this.size} sites`))
        .catch((err: unknown) => {
          this.due = Date.now();
          console.warn(`${new Date().toISOString()} charging ndw-details failed: ${String(err)}`);
        });
    };
    // behind the feeds that start now: those have the sites
    setTimeout(run, 0).unref();
    setInterval(run, RETRY_MS).unref();
  }
}
