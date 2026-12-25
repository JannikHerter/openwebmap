import { existsSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChargeConnectors, PlugType } from "@openwebmap/shared";
import { feedOf } from "../feeds.ts";
import { evseKey, type FeedLocation, forEachJsonArrayItem } from "./parse.ts";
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

/**
 * A charging site and, per connector group, the charge points (EVSE ids) it counts. A charge
 * point with a CCS and a CHAdeMO plug is in both groups (as in the OCPDB feed): the plug
 * filters find it under either.
 */
export interface BfeSite {
  location: FeedLocation;
  evses: string[][];
}

interface BfeRecord {
  EvseID?: string;
  Accessibility?: string;
  Address?: {
    Street?: string | null;
    HouseNum?: string | null;
    PostalCode?: string | null;
    City?: string | null;
  };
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

/** A record without the fields parseBfe doesn't read (payment, opening times, hotline …). */
function slim(r: BfeRecord): BfeRecord {
  return {
    EvseID: r.EvseID,
    Accessibility: r.Accessibility,
    Address: r.Address,
    ChargingFacilities: r.ChargingFacilities,
    ChargingStationNames: r.ChargingStationNames,
    GeoCoordinates: r.GeoCoordinates,
    Plugs: r.Plugs,
  };
}

interface BfeOperator {
  OperatorID?: string;
  OperatorName?: string;
  EVSEDataRecord?: BfeRecord[];
}

const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

/** An OICP plug name ("CCS Combo 2 Plug (Cable Attached)", "Type 2 Outlet" …). */
function plugType(name: string): PlugType {
  if (/^CCS/i.test(name)) return "ccs";
  if (/^CHAdeMO/i.test(name)) return "chademo";
  if (/^Type 2/i.test(name)) return "type2";
  if (/^Type 1/i.test(name)) return "type1";
  return "other";
}

/**
 * The plugs of a charge point, each standard once; a household socket next to a standard plug
 * is no extra way to charge (as in the OCPDB feed).
 */
function plugsOf(names: string[]): PlugType[] {
  const plugs = [...new Set(names.map(plugType))];
  const standard = plugs.filter((p) => p !== "other");
  return standard.length ? standard : ["other"];
}

/**
 * kW of a plug, from the charge point's facilities: OICP doesn't say which facility is which
 * plug, so a DC plug gets the fastest DC facility, an AC plug the fastest AC one, and a
 * facility without a type counts for both.
 */
function powerOf(r: BfeRecord, plug: PlugType): { kw: number; dc: boolean } {
  let ac = 0;
  let dcKw = 0;
  let any = 0;
  for (const f of Array.isArray(r.ChargingFacilities) ? r.ChargingFacilities : []) {
    let p = Number(f.power);
    if (!Number.isFinite(p) || p <= 0) {
      // three phases: √3 × U × I with the voltage between phases (400 V), 3 × U × I with the
      // voltage of one (230 V); 32 A at 400 V is 22 kW, not 38. From 10 kW on whole kW, as
      // the operators that give a power write it (22.2 would be a row of its own next to 22)
      const u = Number(f.Voltage ?? 0);
      const factor = f.powertype === "AC_3_PHASE" ? (u >= 380 ? Math.sqrt(3) : 3) : 1;
      const w = Number(f.Amperage ?? 0) * u * factor;
      p = w >= 10_000 ? Math.round(w / 1000) : Math.round(w / 100) / 10;
    }
    if (!Number.isFinite(p) || p <= 0) continue;
    if (f.powertype === "DC") dcKw = Math.max(dcKw, p);
    else if (f.powertype?.startsWith("AC")) ac = Math.max(ac, p);
    else any = Math.max(any, p);
  }
  // a plug of its own (Tesla) on a facility without a type: DC when it is faster than AC goes
  const dc =
    plug === "ccs" || plug === "chademo" || (plug === "other" && !ac && (dcKw > 0 || any > 43));
  const kw = dc ? dcKw || any : ac || any;
  return { kw: Math.round(kw * 10) / 10, dc };
}

/** Switzerland and Liechtenstein with a margin: positions outside are errors of the file. */
const BOX = { w: 5.8, s: 45.7, e: 10.6, n: 47.9 };
const inBox = (lon: number, lat: number) =>
  lon >= BOX.w && lon <= BOX.e && lat >= BOX.s && lat <= BOX.n;

/**
 * The street with OICP's separate house number (2,182 of 20,194 records in December 2026),
 * where it is one ("5", "12a"; not "0", "n/a", ".", "nan", "A9") and the street doesn't end
 * in it.
 */
export function bfeStreet(street?: string, number?: string): string | undefined {
  if (!street || !number || !/^0*[1-9]/.test(number) || street.endsWith(number)) return street;
  return `${street} ${number}`;
}

/**
 * "lat lon" as [lon, lat] (OICP's "Google" format: a space or a comma between them). Some operators send "lon lat" (26 of 20,000 records in December
 * 2026): swapped back when only that order lies in the box. Others outside it are dropped.
 */
export function bfePosition(google: string): [number, number] | undefined {
  const [a, b] = google
    .trim()
    .split(/\s*[\s,]\s*/)
    .map(Number);
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return;
  if (inBox(b, a)) return [b, a];
  if (inBox(a, b)) return [a, b];
  return undefined;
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
  // Roaming partners list some charge points too (548 ids under two operators in December
  // 2026, a median 19 m apart, sometimes one copy "Restricted access"): one record per id,
  // the owning operator's (the id begins with its OperatorID), also when it is "Restricted
  // access" (a company charger isn't public because a partner lists it), unless it has no
  // position; else the first public one with a position, whatever the files' order. A record
  // of an unexpected shape is skipped, not the whole file.
  const records = new Map<
    string,
    { op: BfeOperator; r: BfeRecord; pos: [number, number] | undefined }
  >();
  const hidden = (r: BfeRecord) =>
    r.Accessibility === "Restricted access" || r.Accessibility === "Test Station";
  let skipped = 0;
  forEachJsonArrayItem(json, "EVSEData", (text) => {
    const item = JSON.parse(text) as BfeOperator | null;
    if (!item || typeof item !== "object") {
      skipped++;
      return;
    }
    const { EVSEDataRecord, ...op } = item;
    for (const full of Array.isArray(EVSEDataRecord) ? EVSEDataRecord : []) {
      try {
        // only what is read below: the records are kept until the whole file is read
        const r = slim(full);
        const id = evseKey(clean(r.EvseID, 100) ?? "");
        if (!id) continue;
        const seen = records.get(id);
        const pos = hidden(r) ? undefined : bfePosition(String(r.GeoCoordinates?.Google ?? ""));
        // whether a copy counts: hidden (it hides the point) or public with a position
        const counts = (x: { r: BfeRecord; pos: unknown }) => hidden(x.r) || !!x.pos;
        const mine = ownedBy(id, op.OperatorID);
        const theirs = seen ? ownedBy(id, seen.op.OperatorID) : false;
        const better = !seen
          ? true
          : mine !== theirs
            ? mine
              ? counts({ r, pos }) || !counts(seen)
              : !counts(seen) && !!pos
            : !(!hidden(seen.r) && seen.pos) && (!!pos || (hidden(seen.r) && !hidden(r)));
        if (better) records.set(id, { op, r, pos });
      } catch {
        skipped++;
      }
    }
  });
  for (const [id, { op, r, pos }] of records) {
    if (hidden(r) || !pos) continue;
    // the plugs first: a record they fail on adds no empty site
    let plugs: Array<{ plug: PlugType; kw: number; dc: boolean }>;
    try {
      plugs = plugsOf(Array.isArray(r.Plugs) ? r.Plugs : []).map((plug) => ({
        plug,
        ...powerOf(r, plug),
      }));
    } catch {
      skipped++;
      continue;
    }
    const [lon, lat] = pos;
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
      const names = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
      const name = clean(
        (names.find((n) => n?.lang === "de") ?? names.find((n) => n?.value))?.value,
      );
      if (name) location.name = name;
      const a = r.Address && typeof r.Address === "object" ? r.Address : {};
      const town = [clean(a.PostalCode, 10), clean(a.City, 100)].filter(Boolean).join(" ");
      const address = [bfeStreet(clean(a.Street), clean(a.HouseNum, 20)), town]
        .filter(Boolean)
        .join(", ");
      if (address) location.address = address;
      site = { location, groups: new Map() };
      sites.set(key, site);
    }
    for (const { plug, kw, dc } of plugs) {
      const gkey = `${plug}:${kw}:${dc}`;
      const group = site.groups.get(gkey) ?? {
        conn: { plug, powerKw: kw, dc, total: 0 },
        evses: [],
      };
      group.conn.total += 1;
      group.evses.push(id);
      site.groups.set(gkey, group);
    }
  }
  if (skipped)
    console.warn(`charging bfe: ${skipped} charge point records of an unexpected shape skipped`);
  const out: BfeSite[] = [];
  for (const { location, groups } of mergeNearby([...sites.values()])) {
    const list = [...groups.values()].sort((a, b) => b.conn.powerKw - a.conn.powerKw);
    location.connectors = list.map((g) => g.conn);
    out.push({ location, evses: list.map((g) => g.evses) });
  }
  return out;
}

/** Charge points of one operator this close to a site's first one belong to that site. */
export const BFE_SITE_RADIUS_M = 25;

/**
 * One site for one station: operators give the charge points of a car park or a hub
 * positions a few metres apart (in December 2026 3,100 of 7,600 sites had one of the same
 * operator within 10 m), and a card would show only part of it. Each site joins the first
 * site of its operator within BFE_SITE_RADIUS_M of it (measured from that first site, so a
 * row of chargers along a street doesn't chain into one).
 */
function mergeNearby<
  S extends {
    location: FeedLocation;
    groups: Map<string, { conn: ChargeConnectors; evses: string[] }>;
  },
>(sites: S[]): S[] {
  const cell = 0.001; // ~110 m north-south, ~75 m east-west: neighbours are in the 3×3 cells
  const grid = new Map<string, S[]>();
  const out: S[] = [];
  for (const site of sites) {
    const [lon, lat] = site.location.lngLat;
    const cx = Math.floor(lon / cell);
    const cy = Math.floor(lat / cell);
    const op = operatorOf(site.location);
    let into: S | undefined;
    for (let dx = -1; dx <= 1 && !into; dx++)
      for (let dy = -1; dy <= 1 && !into; dy++)
        for (const other of grid.get(`${cx + dx}:${cy + dy}`) ?? [])
          if (
            operatorOf(other.location) === op &&
            metres(other.location.lngLat, site.location.lngLat) <= BFE_SITE_RADIUS_M
          ) {
            into = other;
            break;
          }
    if (!into) {
      out.push(site);
      const key = `${cx}:${cy}`;
      grid.set(key, [...(grid.get(key) ?? []), site]);
      continue;
    }
    for (const [key, group] of site.groups) {
      const mine = into.groups.get(key);
      if (!mine) into.groups.set(key, group);
      else {
        mine.conn.total += group.conn.total;
        mine.evses.push(...group.evses);
      }
    }
    into.location.name ??= site.location.name;
    into.location.address ??= site.location.address;
  }
  return out;
}

/** The OperatorID of a site's id ("bfe:CH*EXA@8.53512,47.37524"). */
const operatorOf = (loc: FeedLocation) => loc.id.slice(0, loc.id.indexOf("@"));

function metres(a: [number, number], b: [number, number]): number {
  const kx = 111_320 * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110_574);
}

/** States that say nothing about the charge point now. */
const UNKNOWN = new Set(["Unknown", "EvseNotFound"]);

/** Whether a charge point belongs to an operator: its id begins with the OperatorID ("CH*EXA*E1", "CH*EXA"). */
export function ownedBy(evseId: string, operatorId: string | undefined): boolean {
  if (!operatorId) return false;
  const flat = (v: string) => v.replace(/\*/g, "").toUpperCase();
  return flat(evseId).startsWith(flat(operatorId));
}

/**
 * EVSE id → state, from the status file. Roaming partners report some charge points too
 * (459 ids under two operators in December 2026, the copy of Energie 360° often "Unknown"
 * where Move's knows): a known state wins over an unknown one, and of two known ones the
 * owning operator's.
 */
export function parseBfeStatus(json: Uint8Array): Map<string, string> {
  const states = new Map<string, { state: string; owner: boolean }>();
  let skipped = 0;
  forEachJsonArrayItem(json, "EVSEStatuses", (text) => {
    const op = JSON.parse(text) as {
      OperatorID?: string;
      EVSEStatusRecord?: Array<{ EvseID?: unknown; EVSEStatus?: unknown } | null>;
    } | null;
    if (!op || typeof op !== "object") {
      skipped++;
      return;
    }
    const operator = typeof op.OperatorID === "string" ? op.OperatorID : undefined;
    for (const r of Array.isArray(op.EVSEStatusRecord) ? op.EVSEStatusRecord : []) {
      // the ids as the data file's (parseBfe), a record of another shape skipped
      const id = typeof r?.EvseID === "string" ? evseKey(r.EvseID) : "";
      const state = typeof r?.EVSEStatus === "string" ? r.EVSEStatus : "";
      if (!id || !state) {
        if (r?.EvseID || r?.EVSEStatus || !r) skipped++;
        continue;
      }
      const prev = states.get(id);
      const owner = ownedBy(id, operator);
      if (!prev || UNKNOWN.has(prev.state) || (owner && !prev.owner && !UNKNOWN.has(state)))
        states.set(id, { state, owner });
    }
  });
  if (skipped)
    console.warn(`charging bfe: ${skipped} status records of an unexpected shape skipped`);
  return new Map([...states].map(([id, s]) => [id, s.state]));
}

/**
 * The sites with their live counts: "Available" is free. A group with a charge point of
 * unknown state shows no count, only its number of points ("0 of 2 free" with one of them
 * unknown would read as full; the OCPDB feed does the same).
 */
export function withStates(sites: BfeSite[], states: Map<string, string>): FeedLocation[] {
  return sites.map(({ location, evses }) => ({
    ...location,
    connectors: location.connectors.map((c, i) => {
      const list = (evses[i] ?? []).map((id) => states.get(id));
      const conn: ChargeConnectors = { ...c };
      if (list.length && list.every((s) => s !== undefined && !UNKNOWN.has(s)))
        conn.available = list.filter((s) => s === "Available").length;
      return conn;
    }),
  }));
}

const DATA_EVERY_S = 6 * 3600;
const STATUS_EVERY_S = 120;
/** Without any charge points (a first start whose download failed): try again this often. */
const DATA_RETRY_S = 600;
/** States older than this are dropped: counts from a stalled feed would look live. */
export const BFE_STATES_MAX_AGE_MS = 15 * 60_000;

/** Polls both files and keeps the last good copy of each on disk for a restart. */
export class BfeFeed {
  private readonly status = { sites: feedOf("bfe"), live: feedOf("bfe-live") };
  private sites: BfeSite[] = [];
  private states = new Map<string, string>();
  /** When the charge points and the states were fetched (ms). */
  private dataAt = 0;
  private statesAt = 0;
  /** The states went stale while the file still answers: said once in the log. */
  private staleSaid = false;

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

  /**
   * The sites into the store, with counts only from states younger than
   * BFE_STATES_MAX_AGE_MS; the time the store shows is that of the states behind the counts.
   */
  publish(now = Date.now()): void {
    if (!this.sites.length) return;
    const fresh = this.statesAt > 0 && now - this.statesAt <= BFE_STATES_MAX_AGE_MS;
    if (!fresh && this.statesAt > 0 && !this.staleSaid)
      console.warn(
        `bfe: charge point states from ${new Date(this.statesAt).toISOString()}, older than 15 min: counts left out`,
      );
    else if (fresh && this.staleSaid) console.log("bfe: charge point states fresh again");
    this.staleSaid = !fresh && this.statesAt > 0;
    const states = fresh ? this.states : new Map<string, string>();
    this.store.set(
      "bfe",
      withStates(this.sites, states),
      new Date(fresh ? this.statesAt : this.dataAt),
    );
  }

  /** The last saved files: charge points up to a week old, states up to 15 minutes. */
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
      this.dataAt = data.mtime.getTime();
      if (this.sites.length) this.status.sites.ok(this.sites.length, { at: this.dataAt });
      const status = read("status", BFE_STATES_MAX_AGE_MS);
      if (status) {
        this.states = parseBfeStatus(status.body);
        this.statesAt = status.mtime.getTime();
      }
      this.publish();
      return this.sites.length > 0;
    } catch {
      return false;
    }
  }

  /** The body and when the publisher wrote it (Last-Modified, never later than now). */
  private async download(url: string, name: string): Promise<{ body: Buffer; at: number }> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`BFE ${name}: HTTP ${res.status}`);
    const written = Date.parse(res.headers.get("last-modified") ?? "");
    const at = Number.isFinite(written) ? Math.min(written, Date.now()) : Date.now();
    return { body: Buffer.from(await res.arrayBuffer()), at };
  }

  /** Kept with the publisher's time as the file's, which `loadCached` reads back. */
  private save(name: string, body: Buffer, at: number): void {
    const f = this.file(name);
    if (!f) return;
    // the cache is a convenience: a read-only or full disk mustn't cost the fresh data
    try {
      writeFileSync(`${f}.part`, body);
      utimesSync(`${f}.part`, new Date(at), new Date(at));
      renameSync(`${f}.part`, f);
    } catch {
      // keep going without it
    }
  }

  async refreshData(): Promise<void> {
    const { body, at } = await this.download(BFE_DATA_URL, "charge points");
    const sites = parseBfeData(body);
    if (!sites.length) throw new Error("BFE charge points: none parsed");
    this.sites = sites;
    this.dataAt = at;
    this.status.sites.ok(sites.length);
    this.save("data", body, at);
    this.publish();
  }

  async refreshStatus(): Promise<void> {
    // the states' age is the publisher's (it writes the file every minute): a file that
    // stopped being written ages out like a failed poll, also across restarts
    const { body, at } = await this.download(BFE_STATUS_URL, "states");
    // a slow answer that arrives after a newer one (polls can overlap) doesn't set them back
    if (at < this.statesAt) return;
    const states = parseBfeStatus(body);
    if (!states.size) throw new Error("BFE states: none parsed");
    this.states = states;
    this.statesAt = at;
    this.status.live.ok(states.size, { dataAt: at });
    this.save("status", body, at);
    this.publish();
  }

  feeds() {
    return Object.values(this.status);
  }

  start(): void {
    const log = (msg: string) => console.log(`${new Date().toISOString()} charging bfe: ${msg}`);
    const warn = (err: unknown) =>
      console.warn(`${new Date().toISOString()} charging bfe failed: ${String(err)}`);
    const cached = this.loadCached();
    if (cached) log(`${this.sites.length} sites from cache`);
    const data = () =>
      this.status.sites
        .watch(() => this.refreshData())
        .then(() => log(`${this.sites.length} sites`))
        .catch(warn);
    // a failed poll keeps the last counts until they are too old, then the sites go without
    let lastTry = Date.now();
    const status = () => {
      // states only mean something once the charge points are in: without them (no cache and
      // a failed first download) the charge points are asked again every 10 min, not in 6 h
      if (!this.sites.length) {
        if (Date.now() - lastTry < DATA_RETRY_S * 1000) return;
        lastTry = Date.now();
        void data();
        return;
      }
      void this.status.live
        .watch(() => this.refreshStatus())
        .catch((err: unknown) => {
          warn(err);
          this.publish();
        });
    };
    // a cached file younger than the interval: parsed now (loadCached), downloaded again when
    // it is due, not at each restart (nor with the other feeds' work at the start: a parse of
    // the downloaded file peaks at ~40 MB of heap, on top of the body)
    const due = cached ? Math.max(0, this.dataAt + DATA_EVERY_S * 1000 - Date.now()) : 0;
    const every = () => setInterval(data, DATA_EVERY_S * 1000).unref();
    if (due) {
      status();
      setTimeout(() => {
        void data();
        every();
      }, due).unref();
    } else {
      void data().then(status);
      every();
    }
    setInterval(status, STATUS_EVERY_S * 1000).unref();
  }
}
