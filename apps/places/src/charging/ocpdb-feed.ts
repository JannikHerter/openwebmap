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
  evseState,
  forgetStates,
  OCPDB_BASE,
  type OcpdbEvse,
  type OcpdbSite,
  type OcpdbSource,
  type OcpdbState,
  openSources,
  parseOcpdbLocation,
  parseOcpdbTariffs,
  type RawEvse,
  type RawLocation,
  recount,
  shareConnectorGroup,
} from "./ocpdb.ts";
import { evseKey } from "./parse.ts";
import type { ChargingStore } from "./store.ts";

/**
 * Polls MobiData BW's OCPDB (see ocpdb.ts) politely:
 * - a snapshot every 6 hours: the open sources' German locations and their ad-hoc tariffs,
 *   page by page, one bulk request a minute (the API's limit; it answers 429 beyond that, and
 *   we wait and retry), each page parsed as it arrives so only one raw page is in memory
 * - every minute the charge points the OCPDB changed since the last poll (`modified_since`,
 *   since OCPDB 2.18.0), applied to the snapshot in place.
 * The data is kept on disk (after a snapshot and every 15 minutes), so a restart doesn't
 * start empty.
 *
 * The time of a change is the OCPDB's, not the operator's report time: a third of the reports
 * arrive more than an hour late, and by report time they'd be missed (23 % of the points that
 * changed in ten minutes had another state here, 2026-12-17).
 * Changes show once their transaction is done: 0.7 % more than a minute later, at most 4 minutes
 * (measured), so a poll looks back a minute, and every half hour one looks back over all of
 * the time since the last such look, and 5 minutes more.
 */

interface Options {
  /** Seconds between snapshots. */
  snapshotEveryS?: number;
  /** Seconds between status polls. */
  statusEveryS?: number;
  /** How far before the newest change seen a status poll looks back. */
  lookbackS?: number;
  /** Seconds between the polls that look for changes that showed late, and how late. */
  deepEveryS?: number;
  lateS?: number;
  /** The oldest change a status poll asks for (after a restart); a snapshot has the rest. */
  maxWindowS?: number;
  /** Wait between bulk requests and after a 429 without `Retry-After` (ms). */
  retryMs?: number;
  /** Requests per status poll at most (an hour's changes are ~110). */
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

/** An answer that a retry won't change. */
class HttpError extends Error {}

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
  /** `OcpdbFeed.seenTo` and `snapshotAt`; both missing in files from before 2026-12-18. */
  cursor?: number;
  snapshotAt?: number;
}

/** What the polls find a charge point by: the OCPDB's record, or its EVSE id in an old cache. */
const pollKey = (e: OcpdbEvse) => e.uid ?? e.id;

/** Puts a state in place of an earlier one; says whether the status changed. */
function setState(e: OcpdbEvse, state: OcpdbState): boolean {
  const changed = e.status !== state.status;
  // no `delete`: it makes V8 keep each of the ~145,000 objects as a (bigger) hash table
  e.status = state.status;
  e.at = state.at;
  e.modified = state.modified;
  return changed;
}

/** One JSON document as before, with a line break between pages of sites. Older
 * versions still read it, and neither saving nor loading needs a snapshot-sized string. */
function writeCache(file: string, { sites, ...metadata }: Cache) {
  const part = `${file}.part`;
  const fd = openSync(part, "w");
  try {
    try {
      const header = JSON.stringify(metadata);
      writeFileSync(fd, `${header.slice(0, -1)},"sites":[\n`);
      for (let i = 0; i < sites.length; i += PAGE) {
        const page = JSON.stringify(sites.slice(i, i + PAGE));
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
  /** `pollKey` → the charge point and its site. */
  private points = new Map<string, { site: OcpdbSite; evse: OcpdbEvse }>();
  private sources: OcpdbSource[] = [];
  /** The newest change a poll has seen (the OCPDB's time, epoch seconds). */
  private newest = 0;
  /** Up to here all changes are applied, also those that showed late (epoch seconds). */
  private seenTo = 0;
  /** When the data's snapshot was started (ms); 0: unknown. */
  private snapshotAt = 0;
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
      statusEveryS: 60,
      lookbackS: 60,
      deepEveryS: 1800,
      lateS: 300,
      maxWindowS: 3 * 3600,
      retryMs: 65_000,
      maxStatusPages: 500,
      ...opts,
    };
  }

  /** Charge points with a known state (for tests and logs). */
  get size(): { sites: number; evses: number } {
    return { sites: this.sites.length, evses: this.points.size };
  }

  private request(path: string): Promise<Response> {
    return this.fetchImpl(`${OCPDB_BASE}${path}`, {
      headers: { "user-agent": this.userAgent, accept: "application/json" },
      signal: AbortSignal.timeout(180_000),
    });
  }

  /**
   * A request of the snapshot. It waits out the bulk limit (429) and, for up to ~10 minutes,
   * server errors and a broken network: a snapshot takes 1.5 to 2 hours, and the next one is due
   * 6 hours later.
   */
  private async get<T>(path: string): Promise<T> {
    const bulk = isBulk(path);
    for (let attempt = 0; ; attempt++) {
      if (bulk) {
        const delay = this.nextBulkAt - Date.now();
        if (delay > 0) await sleep(delay);
      }
      const last = attempt >= 10;
      let wait = this.opts.retryMs;
      try {
        const res = await this.request(path);
        if (res.ok) return (await res.json()) as T;
        await res.body?.cancel().catch(() => {}); // a broken body must not hide the status
        // "Requests with offset or limit >= 500 are limited per client … retry later"
        if (last || (res.status !== 429 && res.status < 500))
          throw new HttpError(`ocpdb ${path.split("?")[0]}: HTTP ${res.status}`);
        const after = Number(res.headers.get("retry-after")) * 1000;
        if (after > 0 && after <= 600_000) wait = after;
      } catch (err) {
        if (last || err instanceof HttpError) throw err;
      } finally {
        // the API counts the minute from the end of a request
        if (bulk) this.nextBulkAt = Date.now() + this.opts.retryMs;
      }
      await sleep(wait);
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
      const startedAt = Date.now();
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
      // of a site two hubs carry, a live one with prices wins
      const quietSites = new Set(stopped);
      const rank = (s: OcpdbSite) =>
        (quietSites.has(s) ? 0 : 2) + (s.loc.connectors.some((c) => c.price) ? 1 : 0);
      sites.sort((a, b) => rank(b) - rank(a));
      this.replace(sources, sites, new Date(), Math.floor(startedAt / 1000));
      this.snapshotAt = startedAt;
      // after the merge with the old states. They stay forgotten until the next snapshot:
      // single reports after a source restarts would read as "0 of 4 free"
      for (const site of stopped) forgetStates(site);
      this.save();
    } finally {
      this.snapshotting = false;
    }
  }

  /**
   * New sites in place of the old ones. The download takes up to two hours: where a status poll
   * meanwhile brought a newer state than the page had, that one is kept.
   */
  private replace(sources: OcpdbSource[], all: OcpdbSite[], at: Date, seenTo: number): void {
    const old = this.points;
    this.sources = sources;
    this.points = new Map();
    const byId = new Map<string, OcpdbSite["loc"]>();
    const sites: OcpdbSite[] = [];
    for (const site of all) {
      // the same charge points through two hubs (Eco-Movement and e-clearing.net, ~100 sites):
      // one pin; a charge point id belongs to the first site that has it, and the polls only
      // update that one, so a later site that shares some keeps no state for them
      const ids = site.evses.flatMap((e) => (e.id ? [e.id] : []));
      if (ids.length && ids.every((id) => byId.has(id))) continue;
      sites.push(site);
      let merged = false;
      for (const evse of site.evses) {
        // Parsing the disk cache restores a separate array for every point.
        shareConnectorGroup(evse);
        if (evse.id && byId.has(evse.id)) {
          setState(evse, {});
          merged = true;
          continue;
        }
        if (evse.id) byId.set(evse.id, site.loc);
        const key = pollKey(evse);
        if (!key) continue;
        this.points.set(key, { site, evse });
        const before = (old.get(key) ?? old.get(evse.id))?.evse;
        if (before?.modified && before.modified > (evse.modified ?? 0)) {
          setState(evse, before);
          merged = true;
        }
      }
      if (merged) recount(site);
    }
    this.sites = sites;
    // the next poll gets all changes since the download began: polls meanwhile left out the
    // points that are new in it
    this.seenTo = seenTo;
    this.newest ||= seenTo;
    this.store.set(
      "ocpdb",
      sites.map((s) => s.loc),
      at,
      byId,
    );
  }

  /** Applies what changed at the OCPDB since shortly before the last poll. */
  async poll(): Promise<number> {
    if (this.polling || !this.sites.length) return 0;
    this.polling = true;
    try {
      const now = Math.floor(Date.now() / 1000);
      const seenTo = this.seenTo;
      const deep = now - seenTo >= this.opts.deepEveryS;
      const from = Math.max(
        deep ? seenTo - this.opts.lateS : this.newest - this.opts.lookbackS,
        now - this.opts.maxWindowS,
      );
      const changed = await this.applyChanges(from);
      // unless a snapshot came in meanwhile
      if (deep && this.seenTo === seenTo) this.seenTo = now;
      this.store.touch("ocpdb");
      if (changed && Date.now() - this.savedAt > 15 * 60_000) this.save();
      return changed;
    } finally {
      this.polling = false;
    }
  }

  /**
   * Applies all changes since `from` (epoch seconds), each page as it comes, so what a failed
   * walk got shows too; the next poll asks for them all again. The pages follow the report time
   * (`last_updated`): an `offset` would be a bulk request, and by the time of the change a
   * page can be too small for one second (the OCPDB writes up to ~1,000 points at once, but
   * at most ~100 were reported in one second).
   */
  private async applyChanges(from: number): Promise<number> {
    const iso = (s: number) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
    const query = `/v1/evses?source_uids=${this.sources.map((s) => s.uid).join(",")}&modified_since=${iso(from)}&sorted_by=last_updated&limit=${STATUS_PAGE}`;
    const startedAt = Math.floor(Date.now() / 1000);
    let changed = 0;
    let newest = 0;
    let after = 0;
    for (let page = 0; page < this.opts.maxStatusPages; page++) {
      const res = await this.request(`${query}${after ? `&last_updated_since=${iso(after)}` : ""}`);
      if (!res.ok) throw new Error(`ocpdb status poll: HTTP ${res.status}`);
      const { items = [] } = (await res.json()) as Page<RawEvse>;
      const touched = new Set<OcpdbSite>();
      for (const raw of items) {
        const state = evseState(raw);
        newest = Math.max(newest, state.modified ?? 0);
        const hit = this.points.get(raw.uid ?? "") ?? this.points.get(evseKey(raw.evse_id ?? ""));
        if (!hit || hit.site.stopped) continue;
        // a page of a running snapshot can be newer (the windows overlap)
        if ((hit.evse.modified ?? 0) > (state.modified ?? 0)) continue;
        if (setState(hit.evse, state)) changed++;
        touched.add(hit.site);
      }
      // the store's grid holds the same location objects: they change in place
      for (const site of touched) recount(site);
      if (items.length < STATUS_PAGE) {
        // a change from during a long walk can have been on a page before the ones left
        this.newest = Math.max(this.newest, Math.min(newest, startedAt));
        return changed;
      }
      // the filter is "later than", and others of the page's last second may be missing
      const last = Math.floor(Date.parse(items.at(-1)?.last_updated ?? "") / 1000) || 0;
      after = Math.max(after + 1, last - 1);
    }
    throw new Error(`ocpdb status poll: more than ${this.opts.maxStatusPages} pages`);
  }

  private cacheFile(): string | undefined {
    return this.cacheDir ? join(this.cacheDir, "charging-ocpdb.json") : undefined;
  }

  private save(): void {
    const file = this.cacheFile();
    if (!file) return;
    this.savedAt = Date.now();
    try {
      writeCache(file, {
        at: new Date(this.savedAt).toISOString(),
        sources: this.sources,
        cursor: this.seenTo,
        snapshotAt: this.snapshotAt,
        sites: this.sites,
      });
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
      // files from before the cursor have time prices 60 times too high (2026-12-15 to -18)
      if (!cache.cursor)
        for (const { loc } of cache.sites)
          for (const c of loc.connectors) if (c.price?.minute) delete c.price;
      this.replace(
        cache.sources,
        cache.sites,
        mtime,
        cache.cursor ?? Math.floor(Date.parse(cache.at) / 1000),
      );
      this.snapshotAt = cache.snapshotAt ?? 0;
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
    // status polls catch up on a recent cache; after a longer stop they can't
    const every = this.opts.snapshotEveryS * 1000;
    const stopped = Date.now() / 1000 - this.seenTo > this.opts.maxWindowS;
    // by the age of the snapshot, so that frequent restarts don't put it off for good
    const due = stopped ? 0 : Math.max(0, this.snapshotAt + every - Date.now());
    setTimeout(() => {
      void snapshot();
      setInterval(snapshot, every).unref();
    }, due).unref();
    setInterval(() => {
      this.poll().catch(warn);
    }, this.opts.statusEveryS * 1000).unref();
  }
}
