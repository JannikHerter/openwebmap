import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ChargePrice } from "@openwebmap/shared";
import {
  forgetStates,
  newer,
  OCPDB_BASE,
  type OcpdbSite,
  type OcpdbSource,
  openSources,
  parseOcpdbLocation,
  parseOcpdbRealtime,
  parseOcpdbTariffs,
  type RawLocation,
  recount,
  shareConnectorGroup,
} from "./ocpdb.ts";
import type { ChargingStore } from "./store.ts";

/**
 * Polls MobiData BW's OCPDB (see ocpdb.ts) politely:
 * - a snapshot every 6 hours: the open sources' German locations and their ad-hoc tariffs,
 *   page by page, one bulk request a minute (the API's limit; it answers 429 beyond that, and
 *   we wait and retry), each page parsed as it arrives so only one raw page is in memory
 * - every 70 s the charge points whose state changed since shortly before the last poll
 *   (a few small gzip requests, ~30 kB each), applied to the snapshot in place.
 * The data is kept on disk (after a snapshot and every 15 minutes), so a restart doesn't
 * start empty.
 *
 * Report times are the operators'. Most sources reach the OCPDB within a minute or two of
 * them, EnBW in batches 3–7 minutes late (measured 2026-12-06), so a poll looks back. An answer
 * holds at most 499 sites without counting as bulk, and on a busy afternoon ~400 sites change
 * a minute (Eco-Movement ~190, chargecloud ~120, e-clearing.net ~70): the big sources are
 * asked for on their own. Eco-Movement's two-minute window still overflows on busy afternoons,
 * and its second page is a bulk request: while a snapshot runs (an hour every 6 hours) it
 * holds the one bulk slot, so those pages are mostly refused, and when several groups overflow
 * in one poll only the first gets its second page. What a window misses, and
 * reports later than their window, can be missing until the next snapshot (a filter by when
 * the OCPDB received a state would avoid the overlap: asked MobiData BW).
 */

/**
 * Sources asked for on their own, with their look-back in seconds; all others together with
 * `lookbackS`.
 */
export const LOOKBACK_S: Record<string, number> = {
  datex2_enbw: 600,
  datex2_ecomovement: 60,
  datex2_chargecloud: 120,
};

interface Options {
  /** Seconds between snapshots. */
  snapshotEveryS?: number;
  /** Seconds between status polls. */
  statusEveryS?: number;
  /** How far before the last poll a status poll looks back, unless `LOOKBACK_S` says. */
  lookbackS?: number;
  /** The longest window a status poll asks for (after a restart or a long snapshot). */
  maxWindowS?: number;
  /** Wait between bulk requests and after a 429 without `Retry-After` (ms). */
  retryMs?: number;
  /** Pages of status changes per poll at most (the first is free, the others are bulk). */
  maxStatusPages?: number;
}

/** A source that sent no states for this long has stopped: its sites show no live count. */
const STOPPED_MS = 24 * 3600_000;

const PAGE = 1000;
/** A status page below the API's bulk threshold (limit ≥ 500 counts as bulk). */
const STATUS_PAGE = 499;

/** Requests the API limits to about one a minute per client: `limit` ≥ 500 or any `offset`. */
const isBulk = (path: string) =>
  /[?&]offset=/.test(path) || Number(/[?&]limit=(\d+)/.exec(path)?.[1] ?? 0) >= 500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Page<T> {
  items?: T[];
  next_offset?: number | null;
  /** Some lists (OCPI 3.0 tariffs) give only the total. */
  total_count?: number;
}

interface Cache {
  at: string;
  sources: OcpdbSource[];
  sites: OcpdbSite[];
}

// Do not rebuild a second map of every charge point just to expose its location.
function locationsById(points: ReadonlyMap<string, { site: OcpdbSite }>) {
  return { get: (id: string) => points.get(id)?.site.loc };
}

/** One JSON document as before, with a line break between pages of sites. Older
 * versions still read it, and neither saving nor loading needs a snapshot-sized string. */
function writeCache(file: string, cache: Cache) {
  const part = `${file}.part`;
  const fd = openSync(part, "w");
  try {
    try {
      const header = JSON.stringify({ at: cache.at, sources: cache.sources });
      writeFileSync(fd, `${header.slice(0, -1)},"sites":[\n`);
      for (let i = 0; i < cache.sites.length; i += PAGE) {
        const page = JSON.stringify(cache.sites.slice(i, i + PAGE));
        writeFileSync(fd, `${i ? "," : ""}${page.slice(1, -1)}\n`);
      }
      writeFileSync(fd, "]}");
    } finally {
      closeSync(fd);
    }
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}

function* lines(file: string) {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(256 * 1024);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "";
    for (;;) {
      const n = readSync(fd, bytes);
      if (!n) break;
      const parts = decoder.decode(bytes.subarray(0, n), { stream: true }).split("\n");
      pending += parts[0];
      if (parts.length === 1) continue; // a one-line legacy cache can be tens of MB
      yield pending;
      pending = parts.pop() ?? "";
      yield* parts.slice(1);
    }
    yield pending + decoder.decode();
  } finally {
    closeSync(fd);
  }
}

function readCache(file: string): Cache {
  let cache: Cache | undefined;
  let complete = false;
  for (const line of lines(file)) {
    if (complete) {
      if (line.trim()) throw new Error("trailing data in OCPDB cache");
    } else if (!cache) {
      // Older snapshots contain the whole JSON document on the first line.
      complete = !line.endsWith(',"sites":[');
      cache = JSON.parse(complete ? line : `${line}]}`) as Cache;
    } else if (line === "]}") {
      complete = true;
    } else {
      const first = cache.sites.length === 0;
      if (line.startsWith(",") === first) throw new Error("invalid cache page");
      const page = JSON.parse(`[${first ? line : line.slice(1)}]`) as OcpdbSite[];
      for (const site of page) cache.sites.push(site);
    }
  }
  if (!complete || !cache) throw new Error("incomplete OCPDB cache");
  return cache;
}

export class OcpdbFeed {
  private sites: OcpdbSite[] = [];
  /** Charge point id → its site and index there. */
  private byEvse = new Map<string, { site: OcpdbSite; i: number }>();
  private sources: OcpdbSource[] = [];
  /** When the last status poll started (ISO), the next one looks back from there. */
  private polledAt: string | undefined;
  private snapshotting = false;
  private polling = false;
  private savedAt = 0;
  /** When the next bulk request may go out (ms). */
  private nextBulkAt = 0;

  private readonly store: ChargingStore;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;
  private readonly opts: Required<Options>;

  constructor(
    store: ChargingStore,
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    cacheDir?: string,
    opts: Options = {},
  ) {
    this.store = store;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
    this.opts = {
      snapshotEveryS: 6 * 3600,
      // well above retryMs, so a poll's second page isn't refused by our own pacing
      statusEveryS: 70,
      lookbackS: 120,
      maxWindowS: 900,
      retryMs: 65_000,
      maxStatusPages: 2,
      ...opts,
    };
  }

  /** Charge points with a known state (for tests and logs). */
  get size(): { sites: number; evses: number } {
    return { sites: this.sites.length, evses: this.byEvse.size };
  }

  /** A request that waits out the bulk limit (429) and retries. */
  private async get<T>(path: string): Promise<T> {
    return (await this.request<T>(path, true)) as T;
  }

  /**
   * `wait: false`: gives `undefined` instead of waiting for the bulk limit (status polls can't
   * wait).
   */
  private async request<T>(path: string, wait: boolean): Promise<T | undefined> {
    const bulk = isBulk(path);
    for (let attempt = 0; ; attempt++) {
      if (bulk) {
        const delay = this.nextBulkAt - Date.now();
        if (delay > 0 && !wait) return undefined;
        if (delay > 0) await sleep(delay);
        this.nextBulkAt = Date.now() + this.opts.retryMs;
      }
      const res = await this.fetchImpl(`${OCPDB_BASE}${path}`, {
        headers: { "user-agent": this.userAgent, accept: "application/json" },
        signal: AbortSignal.timeout(180_000),
      });
      if (res.status === 429 && !wait) {
        await res.body?.cancel();
        return undefined;
      }
      if (res.status === 429 && attempt < 10) {
        // "Requests with offset or limit >= 500 are limited per client … retry later"
        await res.body?.cancel();
        const after = Number(res.headers.get("retry-after")) * 1000;
        await sleep(after > 0 && after <= 600_000 ? after : this.opts.retryMs);
        continue;
      }
      if (!res.ok) throw new Error(`ocpdb ${path.split("?")[0]}: HTTP ${res.status}`);
      return (await res.json()) as T;
    }
  }

  /** All pages of a list, one after the other, each handed to `onPage` as it arrives. */
  private async each<T>(path: string, onPage: (items: T[]) => void): Promise<void> {
    let offset = 0;
    let seen = 0;
    for (let pages = 0; pages < 500; pages++) {
      const sep = path.includes("?") ? "&" : "?";
      const page = await this.get<Page<T>>(
        `${path}${sep}limit=${PAGE}${offset ? `&offset=${offset}` : ""}`,
      );
      const items = page.items ?? [];
      seen += items.length;
      onPage(items);
      const next =
        page.next_offset ??
        (items.length === PAGE && (page.total_count ?? 0) > seen ? offset + PAGE : undefined);
      if (!next || next <= offset) break;
      offset = next;
    }
  }

  /** Downloads all open sources' German locations and tariffs, and replaces the data. */
  async snapshot(): Promise<void> {
    if (this.snapshotting) return;
    this.snapshotting = true;
    try {
      const startedAt = new Date().toISOString();
      // below the bulk threshold (there are a few dozen sources)
      const sources = openSources(await this.get("/v1/sources?limit=499"));
      if (!sources.length) throw new Error("ocpdb: no open sources");
      const uids = sources.map((s) => s.uid).join(",");
      const tariffs = new Map<string, ChargePrice>();
      await this.each<Parameters<typeof parseOcpdbTariffs>[0]["items"]>(
        `/ocpi/3.0/tariffs?source_uids=${uids}`,
        (items) => {
          for (const [id, price] of parseOcpdbTariffs({ items: items as never }))
            tariffs.set(id, price);
        },
      );
      const sites: OcpdbSite[] = [];
      const stopped: OcpdbSite[] = [];
      for (const source of sources) {
        const quiet = Date.now() - Date.parse(source.realtimeAt ?? "") > STOPPED_MS;
        await this.each<RawLocation>(
          `/v1/locations?source_uid=${source.uid}&country=DEU`,
          (items) => {
            for (const r of items) {
              const site = parseOcpdbLocation(r, source, tariffs);
              if (site) sites.push(site);
              if (site && quiet) stopped.push(site);
            }
          },
        );
      }
      if (!sites.length) throw new Error("ocpdb: no locations");
      // of a site two hubs carry, a live one with prices (e-clearing.net's are left out) wins
      const quietSites = new Set(stopped);
      const rank = (s: OcpdbSite) =>
        (quietSites.has(s) ? 0 : 2) + (s.loc.connectors.some((c) => c.price) ? 1 : 0);
      sites.sort((a, b) => rank(b) - rank(a));
      this.replace(sources, sites, new Date(), startedAt);
      // after the merge with the old states. They stay forgotten until the next snapshot:
      // single reports after a source restarts would read as "0 of 4 free"
      for (const site of stopped) forgetStates(site);
      this.save();
    } finally {
      this.snapshotting = false;
    }
  }

  /**
   * New sites in place of the old ones. The download takes up to an hour: where a status poll
   * meanwhile brought a newer state than the page had, that one is kept.
   */
  private replace(sources: OcpdbSource[], all: OcpdbSite[], at: Date, polledAt: string): void {
    const old = this.byEvse;
    this.sources = sources;
    this.byEvse = new Map();
    const sites: OcpdbSite[] = [];
    for (const site of all) {
      // the same charge points through two hubs (Eco-Movement and e-clearing.net, ~100 sites):
      // one pin; a charge point id belongs to the first site that has it, and the polls only
      // update that one, so a later site that shares some keeps no state for them
      const ids = site.evses.flatMap((e) => (e.id ? [e.id] : []));
      if (ids.length && ids.every((id) => this.byEvse.has(id))) continue;
      sites.push(site);
      let merged = false;
      site.evses.forEach((e, i) => {
        // Parsing the disk cache restores a separate array for every point.
        shareConnectorGroup(e);
        if (e.id && this.byEvse.has(e.id)) {
          delete e.status;
          delete e.at;
          merged = true;
        }
        if (!e.id || this.byEvse.has(e.id)) return;
        this.byEvse.set(e.id, { site, i });
        const before = old.get(e.id);
        const prev = before?.site.evses[before.i];
        if (prev?.at && (!e.at || newer(prev.at, e.at))) {
          if (prev.status) e.status = prev.status;
          else delete e.status;
          e.at = prev.at;
          merged = true;
        }
      });
      if (merged) recount(site);
    }
    this.sites = sites;
    // changes during the download come with the next status poll
    if (!this.polledAt) this.polledAt = polledAt;
    this.store.set(
      "ocpdb",
      sites.map((s) => s.loc),
      at,
      locationsById(this.byEvse),
    );
  }

  /** Applies the state changes since shortly before the last poll. */
  async poll(): Promise<number> {
    if (this.polling || !this.sites.length || !this.polledAt) return 0;
    this.polling = true;
    try {
      const startedAt = new Date().toISOString();
      const touched = new Set<OcpdbSite>();
      let changed = 0;
      // the big and the late sources on their own, the others together
      const rest = this.sources.filter((s) => LOOKBACK_S[s.uid] === undefined).map((s) => s.uid);
      const groups: Array<[number, string[]]> = this.sources
        .filter((s) => LOOKBACK_S[s.uid] !== undefined)
        .map((s) => [LOOKBACK_S[s.uid] as number, [s.uid]]);
      if (rest.length) groups.push([this.opts.lookbackS, rest]);
      const polledAt = this.polledAt;
      try {
        for (const [lookback, uids] of groups) {
          const from = Math.max(
            Date.parse(polledAt) - lookback * 1000,
            Date.now() - this.opts.maxWindowS * 1000,
          );
          const since = new Date(from).toISOString().replace(/\.\d+Z$/, "Z");
          changed += await this.pollGroup(uids.join(","), since, touched);
        }
      } finally {
        // also when a later request failed: the states applied so far must show (the store's
        // grid holds the same location objects: they change in place)
        for (const site of touched) recount(site);
      }
      this.polledAt = startedAt;
      this.store.touch("ocpdb");
      if (changed && Date.now() - this.savedAt > 15 * 60_000) this.save();
      return changed;
    } finally {
      this.polling = false;
    }
  }

  private async pollGroup(uids: string, since: string, touched: Set<OcpdbSite>): Promise<number> {
    let changed = 0;
    for (let page = 0; page < this.opts.maxStatusPages; page++) {
      // the first page is below the bulk threshold; a further one counts as bulk: if the API
      // refuses it now, the rest comes with the next snapshot. Polls never wait: a refused
      // first page fails the poll, which keeps its window for the next one
      const offset = page * STATUS_PAGE;
      const body = await this.request<Parameters<typeof parseOcpdbRealtime>[0]>(
        `/datex/v3.5/json/realtime?source_uids=${uids}&evse_status_last_updated_since=${since}&limit=${STATUS_PAGE}${offset ? `&offset=${offset}` : ""}`,
        false,
      );
      if (!body && page === 0) throw new Error("ocpdb: status poll refused");
      if (!body) {
        console.warn(
          `${new Date().toISOString()} charging ocpdb: status page ${page + 1} for ${uids} refused (bulk limit); the rest comes with the next snapshot`,
        );
        return changed;
      }
      const { sites, states } = parseOcpdbRealtime(body);
      for (const s of states) {
        const hit = this.byEvse.get(s.id);
        const evse = hit?.site.evses[hit.i];
        if (!hit || !evse || hit.site.stopped) continue;
        // an older report than the one we have (the windows overlap) changes nothing
        if (evse.at && s.at && newer(evse.at, s.at)) continue;
        if (evse.status === s.status && (!s.at || (evse.at && !newer(s.at, evse.at)))) continue;
        if (s.status) evse.status = s.status;
        else delete evse.status;
        if (s.at) evse.at = s.at;
        touched.add(hit.site);
        changed++;
      }
      if (sites < STATUS_PAGE) return changed;
    }
    console.warn(
      `${new Date().toISOString()} charging ocpdb: more state changes than ${this.opts.maxStatusPages} pages since ${since}; the rest comes with the next snapshot`,
    );
    return changed;
  }

  private cacheFile(): string | undefined {
    return this.cacheDir ? join(this.cacheDir, "charging-ocpdb.json") : undefined;
  }

  private save(): void {
    const file = this.cacheFile();
    if (!file) return;
    const cache: Cache = {
      at: new Date().toISOString(),
      sources: this.sources,
      sites: this.sites,
    };
    this.savedAt = Date.now();
    try {
      writeCache(file, cache);
    } catch {
      // the cache is a convenience: a read-only or full disk must not cost the fresh data
    }
  }

  /** The last snapshot from disk, if it's at most two days old. */
  loadCached(maxAgeMs = 2 * 86_400_000): boolean {
    const file = this.cacheFile();
    if (!file || !existsSync(file)) return false;
    try {
      const mtime = statSync(file).mtime;
      if (Date.now() - mtime.getTime() > maxAgeMs) return false;
      const cache = readCache(file);
      if (!cache.sites?.length) return false;
      this.replace(cache.sources, cache.sites, mtime, cache.at);
      return true;
    } catch {
      return false;
    }
  }

  start(): void {
    const log = (msg: string) => console.log(`${new Date().toISOString()} charging ocpdb: ${msg}`);
    const warn = (err: unknown) =>
      console.warn(`${new Date().toISOString()} charging ocpdb failed: ${String(err)}`);
    if (this.loadCached()) log(`${this.size.sites} locations from cache`);
    const snapshot = () =>
      this.snapshot()
        .then(() => log(`${this.size.sites} locations, ${this.size.evses} charge points`))
        .catch(warn);
    // status polls catch up on a recent cache; an older one (or none) needs a snapshot
    const file = this.cacheFile();
    const cacheAge =
      file && existsSync(file) ? Date.now() - statSync(file).mtime.getTime() : Infinity;
    if (cacheAge > this.opts.maxWindowS * 1000) void snapshot();
    setInterval(snapshot, this.opts.snapshotEveryS * 1000).unref();
    setInterval(() => {
      this.poll().catch(warn);
    }, this.opts.statusEveryS * 1000).unref();
  }
}
