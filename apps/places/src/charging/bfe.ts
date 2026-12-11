import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChargeConnectors, PlugType } from "@openwebmap/shared";
import { type FeedLocation, forEachJsonArrayItem } from "./parse.ts";
import type { ChargingStore } from "./store.ts";

/**
 * Switzerland's charging points with their live state, from the Swiss Federal Office of
 * Energy (SFOE/BFE, "ich-tanke-strom.ch"), two OICP files on data.geo.admin.ch:
 * - the charge points (EVSEData: position, operator, plugs, power), ~1 MB gzipped (27 MB of
 *   JSON), fetched every 6 hours: sites change rarely;
 * - their states (EVSEStatuses: Available, Occupied, OutOfService, Unknown …), ~180 kB,
 *   regenerated every minute and fetched every 2 minutes.
 * Terms "Opendata BY ASK" (geocat.ch metadata): free use, the source must be named
 * ("Bundesamt für Energie BFE"), commercial use only with the SFOE's permission. OpenWebMap
 * is non-commercial; docs/data-sources/charging.md says what changes if that changes.
 * Feed texts are untrusted (kept as plain strings).
 */
export const BFE_DATA_URL =
  "https://data.geo.admin.ch/ch.bfe.ladestellen-elektromobilitaet/data/oicp/ch.bfe.ladestellen-elektromobilitaet.json";
export const BFE_STATUS_URL =
  "https://data.geo.admin.ch/ch.bfe.ladestellen-elektromobilitaet/status/oicp/ch.bfe.ladestellen-elektromobilitaet.json";

/** A charging site and, per connector group, the charge points (EVSE ids) it counts. */
export interface BfeSite {
  location: FeedLocation;
  evses: string[][];
}

interface BfeRecord {
  EvseID?: string;
  Accessibility?: string;
  Address?: { Street?: string | null; PostalCode?: string | null; City?: string | null };
  ChargingFacilities?: Array<{
    power?: string | number | null;
    powertype?: string | null;
    Amperage?: number | null;
    Voltage?: number | null;
  }> | null;
  /** Usually a list per language; some operators send one object. */
  ChargingStationNames?:
    | Array<{ lang?: string; value?: string }>
    | { lang?: string; value?: string }
    | null;
  GeoCoordinates?: { Google?: string | null };
  Plugs?: string[] | null;
}

interface BfeOperator {
  OperatorID?: string;
  OperatorName?: string;
  EVSEDataRecord?: BfeRecord[];
}

const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

/** OICP plug names; a charge point with several plugs counts as its fastest standard. */
function plugOf(plugs: string[]): PlugType {
  const has = (re: RegExp) => plugs.some((p) => re.test(p));
  if (has(/^CCS/i)) return "ccs";
  if (has(/^CHAdeMO/i)) return "chademo";
  if (has(/^Type 2/i)) return "type2";
  if (has(/^Type 1/i)) return "type1";
  return "other";
}

/** Power in kW and whether it's DC, from the facilities (the fastest one). */
function powerOf(r: BfeRecord, plug: PlugType): { kw: number; dc: boolean } {
  let kw = 0;
  let dc = plug === "ccs" || plug === "chademo";
  for (const f of r.ChargingFacilities ?? []) {
    let p = Number(f.power);
    if (!Number.isFinite(p) || p <= 0) {
      const phases = f.powertype === "AC_3_PHASE" ? 3 : 1;
      p = ((f.Amperage ?? 0) * (f.Voltage ?? 0) * phases) / 1000;
    }
    if (p > kw) kw = p;
    if (f.powertype === "DC") dc = true;
  }
  return { kw: Math.round(kw * 10) / 10, dc };
}

/**
 * The charge points of the data file, grouped into sites: the same operator at the same
 * position (the file has one record per charge point; some operators give each its own
 * station id). "Restricted access" (private and company sites) and test stations are left out.
 */
export function parseBfeData(json: Uint8Array): BfeSite[] {
  const sites = new Map<
    string,
    { location: FeedLocation; groups: Map<string, { conn: ChargeConnectors; evses: string[] }> }
  >();
  forEachJsonArrayItem(json, "EVSEData", (text) => {
    const op = JSON.parse(text) as BfeOperator;
    for (const r of op.EVSEDataRecord ?? []) {
      if (r.Accessibility === "Restricted access" || r.Accessibility === "Test Station") continue;
      const id = clean(r.EvseID, 100);
      const [lat, lon] = (r.GeoCoordinates?.Google ?? "").split(/\s+/).map(Number);
      if (!id || lat === undefined || lon === undefined) continue;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
      const plug = plugOf(r.Plugs ?? []);
      const { kw, dc } = powerOf(r, plug);
      const key = `${op.OperatorID ?? ""}@${lon.toFixed(5)},${lat.toFixed(5)}`;
      let site = sites.get(key);
      if (!site) {
        const location: FeedLocation = {
          id: `bfe:${key}`,
          lngLat: [lon, lat],
          connectors: [],
          source: "bfe",
        };
        const operator = clean(op.OperatorName);
        if (operator) location.operator = operator;
        const raw = r.ChargingStationNames;
        const names = Array.isArray(raw) ? raw : raw ? [raw] : [];
        const name = clean(
          (names.find((n) => n.lang === "de") ?? names.find((n) => n.value))?.value,
        );
        if (name) location.name = name;
        const a = r.Address ?? {};
        const town = [clean(a.PostalCode, 10), clean(a.City, 100)].filter(Boolean).join(" ");
        const address = [clean(a.Street), town].filter(Boolean).join(", ");
        if (address) location.address = address;
        site = { location, groups: new Map() };
        sites.set(key, site);
      }
      const gkey = `${plug}:${kw}:${dc}`;
      const group = site.groups.get(gkey) ?? {
        conn: { plug, powerKw: kw, dc, total: 0 },
        evses: [],
      };
      group.conn.total += 1;
      group.evses.push(id);
      site.groups.set(gkey, group);
    }
  });
  const out: BfeSite[] = [];
  for (const { location, groups } of sites.values()) {
    const list = [...groups.values()].sort((a, b) => b.conn.powerKw - a.conn.powerKw);
    location.connectors = list.map((g) => g.conn);
    out.push({ location, evses: list.map((g) => g.evses) });
  }
  return out;
}

/** EVSE id → state, from the status file. */
export function parseBfeStatus(json: Uint8Array): Map<string, string> {
  const states = new Map<string, string>();
  forEachJsonArrayItem(json, "EVSEStatuses", (text) => {
    const op = JSON.parse(text) as {
      EVSEStatusRecord?: Array<{ EvseID?: string; EVSEStatus?: string }>;
    };
    for (const r of op.EVSEStatusRecord ?? [])
      if (r.EvseID && r.EVSEStatus) states.set(r.EvseID, r.EVSEStatus);
  });
  return states;
}

/** States that say nothing about the charge point now. */
const UNKNOWN = new Set(["Unknown", "EvseNotFound"]);

/**
 * The sites with their live counts: "Available" is free; a group none of whose charge points
 * has a known state shows no count (only its number of points).
 */
export function withStates(sites: BfeSite[], states: Map<string, string>): FeedLocation[] {
  return sites.map(({ location, evses }) => ({
    ...location,
    connectors: location.connectors.map((c, i) => {
      const known = (evses[i] ?? [])
        .map((id) => states.get(id))
        .filter((s) => s && !UNKNOWN.has(s));
      const conn: ChargeConnectors = { ...c };
      if (known.length) conn.available = known.filter((s) => s === "Available").length;
      return conn;
    }),
  }));
}

const DATA_EVERY_S = 6 * 3600;
const STATUS_EVERY_S = 120;

/** Polls both files and keeps the last good copy of each on disk for a restart. */
export class BfeFeed {
  private sites: BfeSite[] = [];
  private states = new Map<string, string>();

  private readonly store: ChargingStore;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;

  constructor(
    store: ChargingStore,
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    cacheDir?: string,
  ) {
    this.store = store;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
  }

  private file(name: string): string | undefined {
    return this.cacheDir ? join(this.cacheDir, `charging-bfe-${name}.json`) : undefined;
  }

  private publish(at?: Date): void {
    if (this.sites.length) this.store.set("bfe", withStates(this.sites, this.states), at);
  }

  /** The last saved files: charge points up to a week old, states up to an hour. */
  loadCached(): boolean {
    const read = (name: string, maxAgeMs: number) => {
      const f = this.file(name);
      if (!f || !existsSync(f)) return undefined;
      const mtime = statSync(f).mtime;
      return Date.now() - mtime.getTime() <= maxAgeMs
        ? { body: readFileSync(f), mtime }
        : undefined;
    };
    try {
      const data = read("data", 7 * 86_400_000);
      if (!data) return false;
      this.sites = parseBfeData(data.body);
      const status = read("status", 3_600_000);
      if (status) this.states = parseBfeStatus(status.body);
      this.publish(status?.mtime ?? data.mtime);
      return this.sites.length > 0;
    } catch {
      return false;
    }
  }

  private async download(url: string, name: string): Promise<Buffer> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`BFE ${name}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  private save(name: string, body: Buffer): void {
    const f = this.file(name);
    if (!f) return;
    // the cache is a convenience: a read-only or full disk mustn't cost the fresh data
    try {
      writeFileSync(`${f}.part`, body);
      renameSync(`${f}.part`, f);
    } catch {
      // keep going without it
    }
  }

  async refreshData(): Promise<void> {
    const body = await this.download(BFE_DATA_URL, "charge points");
    const sites = parseBfeData(body);
    if (!sites.length) throw new Error("BFE charge points: none parsed");
    this.sites = sites;
    this.save("data", body);
    this.publish();
  }

  async refreshStatus(): Promise<void> {
    const body = await this.download(BFE_STATUS_URL, "states");
    const states = parseBfeStatus(body);
    if (!states.size) throw new Error("BFE states: none parsed");
    this.states = states;
    this.save("status", body);
    this.publish();
  }

  start(): void {
    const log = (msg: string) => console.log(`${new Date().toISOString()} charging bfe: ${msg}`);
    const warn = (err: unknown) =>
      console.warn(`${new Date().toISOString()} charging bfe failed: ${String(err)}`);
    if (this.loadCached()) log(`${this.sites.length} sites from cache`);
    const data = () =>
      this.refreshData()
        .then(() => log(`${this.sites.length} sites`))
        .catch(warn);
    const status = () => this.refreshStatus().catch(warn);
    // states only mean something once the charge points are in
    void data().then(status);
    setInterval(data, DATA_EVERY_S * 1000).unref();
    setInterval(status, STATUS_EVERY_S * 1000).unref();
  }
}
