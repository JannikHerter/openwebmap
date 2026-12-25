// Polls GBFS feeds: auto-discovery (gbfs.json) → the files we use, each on its own schedule.
//
// - A file is fetched again after its `ttl`, never sooner (and not before minIntervalS, 60 s).
//   Errors back off exponentially up to 15 min.
// - With idleIntervalS a feed is polled like that only while somebody plans near it (want()) and
//   hotS afterwards. The others are looked at every idleIntervalS: the store has to know where
//   they are. Then the files that say how many vehicles there are now come first, the ones that
//   hardly change (LIVE has the others) not before staticIntervalS.
// - hostGapMs lies between two requests to one host, except for the feeds somebody waits for.
// - Conditional requests: If-None-Match with the ETag, else If-Modified-Since with
//   Last-Modified; a 304 keeps the parsed data. The validators of a response are kept only
//   once it parsed, so a broken file is fetched again in full instead of answered with 304.
//   Many servers never answer 304: a file with the same bytes as before counts as one.
// - Responses are capped (maxBytes) and time out (timeoutMs).
// - File URLs from gbfs.json and redirect targets must pass feedUrlProblem() (./urls.ts: same
//   registrable domain as the configured URL, https, no IPs); redirects are followed by hand,
//   at most MAX_REDIRECTS.
// - A failing file keeps its last good data; the error is reported per feed in status() and
//   logged when it changes.
//   Station/vehicle status that is too old is ignored by the store (see maxStatusAgeS).
// - Several feeds at a time (concurrency, at most hostConcurrency from one publisher), after
//   the first round spread over minIntervalS; files of one feed are fetched one after another.
// - The files of a feed that changed go to the store packed (packed.ts), in one step. The
//   poller keeps nothing of them but the times.
// - saveDir: every fetched file is also written to <saveDir>/<feedId>/<file>.json together
//   with manifest.json, which GbfsStore.fromSnapshot() reads.

import { hash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describeError } from "@openwebmap/shared/errors";
import { namedCredits } from "@openwebmap/shared/transit-attribution";
import { PARTS, type Part, packFeed } from "./packed.ts";
import { applyFile, FEED_FILES, type FeedFileName, parseDiscovery } from "./parse.ts";
import type { GbfsStore, SnapshotManifest } from "./store.ts";
import type { FeedConfig, ParsedFeed } from "./types.ts";
import { feedUrlProblem } from "./urls.ts";

export interface GbfsPollerOptions {
  feeds: FeedConfig[];
  /** Where the feeds go: the store, or its thread (polling.ts). */
  store: Pick<GbfsStore, "registerFeeds" | "update" | "setError">;
  userAgent: string;
  fetch?: typeof fetch;
  /** ms since epoch; default Date.now */
  now?: () => number;
  minIntervalS?: number;
  /** How often to look at a feed nobody asks for; without it all are polled all the time. */
  idleIntervalS?: number;
  /** How long a feed is polled after want(). */
  hotS?: number;
  /** The shortest time between two looks at a file that hardly changes. */
  staticIntervalS?: number;
  hostGapMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** Feeds at the same time. */
  concurrency?: number;
  /** Of them, from the same host. */
  hostConcurrency?: number;
  /** How often start() checks for due files. */
  tickMs?: number;
  saveDir?: string;
  log?: (msg: string) => void;
}

interface FileState {
  url: string;
  etag?: string;
  lastModified?: string;
  /** Hash of the last good response. */
  digest?: string;
  ttlS?: number;
  lastUpdated?: number;
  /** After a failure, when to try again (ms). */
  retryAt?: number;
  failures: number;
  /** When the last good answer came, a 304 too (ms). */
  fetchedAt?: number;
  error?: string;
}

interface FeedState {
  cfg: FeedConfig;
  host: string;
  discovery: FileState;
  files: Map<FeedFileName, FileState>;
  /** The times of all files, and while the feed is updated the new files. */
  parsed: ParsedFeed;
  /**
   * Files the feed no longer has, until the store knows. At first any: the store may still have
   * them from a poller before this one.
   */
  gone: Set<Part>;
  /** File URLs of gbfs.json we don't fetch (see feedUrlProblem), as an error text. */
  rejected?: string;
  /** Polled at its ttl until then (ms). */
  hotUntil: number;
  /** Who waits for its live files (want()). */
  waiting: Array<() => void>;
  /** The error text last logged ("" = none). */
  logged: string;
}

interface Fetched {
  text: string;
  etag?: string;
  lastModified?: string;
}

const MAX_BACKOFF_S = 900;
/** A longer ttl is a mistake: the file would never be looked at again. */
const MAX_TTL_S = 7 * 86_400;
/** Feeds somebody waits for start even when this many too many run. */
const EXTRA = 4;
/** The files that say what can be rented now. */
const LIVE = new Set<FeedFileName>(["station_status", "vehicle_status", "free_bike_status"]);
const MAX_REDIRECTS = 5;
const REDIRECT = new Set([301, 302, 303, 307, 308]);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse messages quote the (untrusted) body
    throw new Error("invalid JSON");
  }
}

/** Keeps the validators of a response that was applied successfully. */
function keepValidators(s: FileState, r: Fetched): void {
  if (r.etag) s.etag = r.etag;
  else delete s.etag;
  if (r.lastModified) s.lastModified = r.lastModified;
  else delete s.lastModified;
}

/**
 * Reads and validates the feed list (scripts/data/sharing-feeds.py json). `headers`: the values
 * we have for the headers that feeds ask for.
 */
export async function loadFeedList(
  path: string,
  headers?: Record<string, string>,
): Promise<FeedConfig[]> {
  const json: unknown = JSON.parse(await readFile(path, "utf8"));
  return validateFeedList(json, headers);
}

export function validateFeedList(
  json: unknown,
  headers: Record<string, string> = {},
): FeedConfig[] {
  if (!Array.isArray(json)) throw new Error("feed list: expected an array");
  const seen = new Set<string>();
  return json.flatMap((f, i) => {
    const o = f as Record<string, unknown> | null;
    const id = o?.id;
    const url = o?.url;
    if (typeof id !== "string" || !/^[\p{L}\p{N}_.-]+$/u.test(id) || id.startsWith(".")) {
      throw new Error(`feed list: entry ${i}: invalid id`);
    }
    if (seen.has(id)) throw new Error(`feed list: duplicate id ${id}`);
    seen.add(id);
    let u: URL;
    try {
      u = new URL(String(url));
    } catch {
      throw new Error(`feed list: ${id}: invalid url`);
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      throw new Error(`feed list: ${id}: url must be http(s)`);
    }
    const feed: FeedConfig = { id, url: u.href };
    if (o?.header !== undefined) {
      // without its header the publisher doesn't want to be asked at all
      const name = String(o.header);
      const value = Object.hasOwn(headers, name) ? headers[name] : undefined;
      if (!value) return [];
      feed.headers = { [name]: value };
    }
    const credit = namedCredits([o?.credit])[0];
    if (credit) feed.credit = credit;
    if (typeof o?.country === "string") feed.country = o.country;
    return [feed];
  });
}

class NotModified {}
class Gone extends Error {}

export class GbfsPoller {
  private readonly opts: Required<Omit<GbfsPollerOptions, "saveDir" | "log">> &
    Pick<GbfsPollerOptions, "saveDir" | "log">;
  private readonly feeds = new Map<string, FeedState>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  /** Feeds being updated. */
  private readonly running = new Map<FeedState, Promise<void>>();
  /** Feeds that may still be started before the next tick, not counting new ones. */
  private budget = 0;
  /** When the next request may go to a host (ms). */
  private readonly hostNext = new Map<string, number>();

  constructor(opts: GbfsPollerOptions) {
    this.opts = {
      fetch: globalThis.fetch,
      now: Date.now,
      minIntervalS: 60,
      idleIntervalS: 0,
      hotS: 1200,
      staticIntervalS: 0,
      hostGapMs: 0,
      timeoutMs: 30_000,
      maxBytes: 16 * 1024 * 1024, // the largest real file is ~2.3 MB
      // a thousand feeds need ~20 at 0.2–0.5 s per file; always more than one host may take
      concurrency: Math.min(32, Math.max(8, Math.ceil(opts.feeds.length / 32))),
      hostConcurrency: 4,
      tickMs: 1000,
      ...opts,
    };
    for (const cfg of opts.feeds) {
      this.feeds.set(cfg.id, {
        cfg,
        host: new URL(cfg.url).host,
        discovery: { url: cfg.url, failures: 0 },
        files: new Map(),
        parsed: {},
        gone: new Set(PARTS),
        hotUntil: 0,
        waiting: [],
        logged: "",
      });
    }
    opts.store.registerFeeds(opts.feeds.map((f) => f.id));
  }

  /** Polls whatever is due, now and every tickMs. */
  start(): void {
    if (this.timer) return;
    this.abort = new AbortController();
    const { tickMs, minIntervalS } = this.opts;
    // twice what it takes to ask all of them once per minIntervalS
    const perTick = Math.ceil((2 * this.feeds.size * tickMs) / (minIntervalS * 1000));
    const tick = () => {
      this.budget = perTick;
      this.fill();
    };
    this.timer = setInterval(tick, tickMs);
    this.timer.unref?.();
    tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.abort.abort();
    await Promise.all(this.running.values());
  }

  /** Polls these feeds from now on for hotS, and resolves when their live files are up to date. */
  async want(ids: string[]): Promise<void> {
    const now = this.opts.now();
    const ready = ids.flatMap((id) => {
      const f = this.feeds.get(id);
      if (!f) return [];
      f.hotUntil = now + this.opts.hotS * 1000;
      if (!this.running.has(f) && this.liveDueAt(f) > now) return [];
      return [new Promise<void>((resolve) => f.waiting.push(resolve))];
    });
    this.fill();
    await Promise.all(ready);
  }

  /** Starts due feeds as far as the budget goes, and again whenever one is done. */
  private fill(): void {
    if (!this.timer) return;
    this.startSome(this.due(), (f) => {
      if (f.waiting.length) return true;
      if (isNew(f.discovery)) return true; // all are new at first: they don't wait
      return this.budget-- > 0;
    });
  }

  /** Updates all feeds with a due file and resolves when they are done. */
  async pollDue(): Promise<void> {
    const due = this.due();
    while (due.length && !this.abort.signal.aborted) {
      this.startSome(due);
      await Promise.race(this.running.values());
    }
    await Promise.all(this.running.values());
  }

  /** When to fetch a file again (ms); `live`: it is one of LIVE. */
  private dueAt(f: FeedState, s: FileState, live: boolean): number {
    if (s.retryAt !== undefined) return s.retryAt;
    if (s.fetchedAt === undefined) return 0;
    const { minIntervalS, idleIntervalS, staticIntervalS, now } = this.opts;
    const atLeast =
      idleIntervalS && f.hotUntil <= now()
        ? idleIntervalS
        : live
          ? minIntervalS
          : Math.max(minIntervalS, staticIntervalS);
    return s.fetchedAt + Math.max(atLeast, Math.min(s.ttlS ?? 0, MAX_TTL_S)) * 1000;
  }

  /** When the feed's live files are due; those of a feed not looked at yet are. */
  private liveDueAt(f: FeedState): number {
    if (isNew(f.discovery)) return 0;
    const live = [...f.files].filter(([name]) => LIVE.has(name));
    return Math.min(...live.map(([, s]) => this.dueAt(f, s, true)));
  }

  /** The feeds with a due file: first those somebody waits for, then the one waiting longest. */
  private due(): FeedState[] {
    const now = this.opts.now();
    return [...this.feeds.values()]
      .filter((f) => !this.running.has(f))
      .map((f) => ({
        f,
        at: Math.min(
          this.dueAt(f, f.discovery, false),
          ...[...f.files].map(([name, s]) => this.dueAt(f, s, LIVE.has(name))),
        ),
      }))
      .filter(({ at }) => at <= now)
      .sort((a, b) => Number(!a.f.waiting.length) - Number(!b.f.waiting.length) || a.at - b.at)
      .map(({ f }) => f);
  }

  /** Starts as many of the feeds as may run now and takes them off the list. */
  private startSome(due: FeedState[], mayStart: (f: FeedState) => boolean = () => true): void {
    for (let i = 0; i < due.length; ) {
      const f = due[i] as FeedState;
      const extra = f.waiting.length ? EXTRA : 0;
      if (this.running.size >= this.opts.concurrency + extra) break;
      let sameHost = 0;
      for (const o of this.running.keys()) if (o.host === f.host) sameHost++;
      // (a busy host's feeds don't use up the budget: the others get their turn)
      if (sameHost >= this.opts.hostConcurrency + extra || !mayStart(f)) {
        i++;
        continue;
      }
      due.splice(i, 1);
      const job = this.updateFeed(f).finally(() => {
        this.running.delete(f);
        this.fill();
      });
      this.running.set(f, job);
    }
  }

  private succeeded(s: FileState): void {
    s.failures = 0;
    s.fetchedAt = this.opts.now();
    delete s.retryAt;
    delete s.error;
  }

  private failed(s: FileState, e: unknown): void {
    s.failures++;
    const backoff = Math.min(MAX_BACKOFF_S, this.opts.minIntervalS * 2 ** (s.failures - 1));
    s.retryAt = this.opts.now() + backoff * 1000;
    s.error = errorText(e);
  }

  /** Waits for the feed's turn at its host. */
  private async turn(f: FeedState): Promise<void> {
    const { hostGapMs, now } = this.opts;
    if (!hostGapMs || f.waiting.length) return;
    const at = Math.max(now(), this.hostNext.get(f.host) ?? 0);
    this.hostNext.set(f.host, at + hostGapMs);
    if (at > now())
      await delay(at - now(), undefined, { signal: this.abort.signal }).catch(() => {});
  }

  /**
   * GET with conditional headers, size cap and timeout; redirects only to URLs allowed for the
   * feed. Throws NotModified on 304.
   */
  private async get(s: FileState, f: FeedState): Promise<Fetched> {
    await this.turn(f);
    const headers: Record<string, string> = {
      // (redirects stay on the feed's domain too)
      ...f.cfg.headers,
      "User-Agent": this.opts.userAgent,
      Accept: "application/json",
    };
    if (s.etag) headers["If-None-Match"] = s.etag;
    else if (s.lastModified) headers["If-Modified-Since"] = s.lastModified;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.opts.timeoutMs)]);
    let url = s.url;
    let res: Response;
    for (let hops = 0; ; hops++) {
      res = await this.opts.fetch(url, { headers, signal, redirect: "manual" });
      if (!REDIRECT.has(res.status)) break;
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) throw new Error(`HTTP ${res.status} without Location`);
      if (hops >= MAX_REDIRECTS) throw new Error("too many redirects");
      let next: string;
      try {
        next = new URL(location, url).href;
      } catch {
        throw new Error("redirect to an invalid URL");
      }
      const problem = feedUrlProblem(f.cfg.url, next);
      if (problem) throw new Error(`redirect not followed: ${problem}`);
      url = next;
    }
    if (res.status === 304) {
      await res.body?.cancel();
      throw new NotModified();
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404 || res.status === 410) throw new Gone(`HTTP ${res.status}`);
      throw new Error(`HTTP ${res.status}`);
    }
    const max = this.opts.maxBytes;
    if (Number(res.headers.get("content-length") ?? 0) > max) {
      await res.body?.cancel();
      throw new Error(`response larger than ${max} bytes`);
    }
    let text: string;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
          await reader.cancel();
          throw new Error(`response larger than ${max} bytes`);
        }
        chunks.push(value);
      }
      text = Buffer.concat(chunks).toString("utf8");
    } else {
      text = await res.text();
    }
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    return {
      text,
      ...(etag && { etag }),
      ...(lastModified && { lastModified }),
    };
  }

  private async save(feedId: string, name: string, text: string): Promise<void> {
    if (!this.opts.saveDir) return;
    const dir = join(this.opts.saveDir, feedId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${name}.json`), text);
  }

  /** Writes manifest.json for the files saved so far. */
  async saveManifest(): Promise<void> {
    if (!this.opts.saveDir) return;
    const manifest: SnapshotManifest = {
      savedAt: new Date(this.opts.now()).toISOString(),
      feeds: [...this.feeds.values()].map((f) => ({
        id: f.cfg.id,
        url: f.cfg.url,
        files: Object.fromEntries(
          [...f.files]
            .filter(([, s]) => s.fetchedAt !== undefined && s.error === undefined)
            .map(([name, s]) => [name, { url: s.url, fetchedAt: s.fetchedAt as number }]),
        ),
      })),
    };
    await mkdir(this.opts.saveDir, { recursive: true });
    const tmp = join(this.opts.saveDir, "manifest.json.tmp");
    await writeFile(tmp, `${JSON.stringify(manifest, null, 1)}\n`);
    await rename(tmp, join(this.opts.saveDir, "manifest.json"));
  }

  private async updateDiscovery(f: FeedState): Promise<void> {
    const d = f.discovery;
    try {
      const r = await this.get(d, f);
      const file = parseDiscovery(parseJson(r.text));
      await this.save(f.cfg.id, "gbfs", r.text);
      if (file.data.feeds.size === 0) throw new Error("discovery lists no files");
      // free_bike_status only when there is no vehicle_status (MOTIS tries 3.x first)
      const urls = new Map<FeedFileName, string>();
      const rejected: string[] = [];
      for (const name of FEED_FILES) {
        const url = file.data.feeds.get(name);
        if (!url) continue;
        const problem = feedUrlProblem(f.cfg.url, url);
        if (problem) {
          rejected.push(`${name} (${problem})`);
          continue;
        }
        if (name === "free_bike_status" && urls.has("vehicle_status")) continue;
        urls.set(name, url);
      }
      if (urls.size === 0 && rejected.length > 0) {
        throw new Error(`no allowed file URLs: ${rejected.join(", ")}`);
      }
      keepValidators(d, r);
      if (file.ttlS !== undefined) d.ttlS = file.ttlS;
      else delete d.ttlS;
      for (const name of [...f.files.keys()]) {
        if (!urls.has(name)) {
          f.files.delete(name);
          dropFile(f, name);
        }
      }
      for (const [name, url] of urls) {
        const old = f.files.get(name);
        if (!old || old.url !== url) f.files.set(name, { url, failures: 0 });
      }
      if (rejected.length > 0) f.rejected = `file URLs not allowed: ${rejected.join(", ")}`;
      else delete f.rejected;
      this.succeeded(d);
    } catch (e) {
      if (e instanceof NotModified) this.succeeded(d);
      else this.failed(d, e);
    }
  }

  /** Lets those go on who wait for the feed, once its live files are up to date (or fail). */
  private ready(f: FeedState): void {
    if (f.waiting.length && this.liveDueAt(f) > this.opts.now())
      for (const go of f.waiting.splice(0)) go();
  }

  /** Fetches the feed's due files, or only the live ones, and hands what changed to the store. */
  private async updateFiles(f: FeedState, onlyLive: boolean, changed = false): Promise<void> {
    for (const name of FEED_FILES) {
      const s = f.files.get(name);
      const live = LIVE.has(name);
      if (!s || (onlyLive && !live) || this.abort.signal.aborted) continue;
      if (this.dueAt(f, s, live) > this.opts.now()) continue;
      try {
        const res = await this.get(s, f);
        const digest = hash("sha1", res.text);
        if (digest === s.digest) {
          keepValidators(s, res);
          throw new NotModified();
        }
        const fetchedAt = this.opts.now();
        const r = applyFile(f.parsed, name, parseJson(res.text), fetchedAt);
        await this.save(f.cfg.id, name, res.text);
        keepValidators(s, res);
        f.parsed = r.feed;
        s.digest = digest;
        s.ttlS = r.ttlS;
        s.lastUpdated = r.lastUpdated;
        this.succeeded(s);
        changed = true;
      } catch (e) {
        if (e instanceof NotModified) {
          const now = this.opts.now();
          const at = Math.min(now, s.lastUpdated ?? now);
          if (name === "station_status") f.parsed = { ...f.parsed, stationStatusAt: at };
          else if (live) f.parsed = { ...f.parsed, vehicleStatusAt: at };
          this.succeeded(s);
          changed = true;
          continue;
        }
        if (this.abort.signal.aborted) break;
        this.failed(s, e);
        // moved? gbfs.json says where to
        if (live && s.failures === 1 && e instanceof Gone) delete f.discovery.fetchedAt;
      }
    }
    if (!changed) return;
    const { parts, times } = packFeed(f.parsed);
    f.parsed = times;
    for (const part of f.gone) parts[part] ??= null;
    f.gone.clear();
    this.opts.store.update(f.cfg.id, { parts, times });
  }

  private async updateFeed(f: FeedState): Promise<void> {
    try {
      const before = f.files.size;
      if (before) await this.updateFiles(f, true);
      this.ready(f);
      let changed = false;
      if (this.dueAt(f, f.discovery, false) <= this.opts.now() && !this.abort.signal.aborted) {
        await this.updateDiscovery(f);
        changed = f.files.size !== before;
      }
      // (all of them: discovery may have named new live ones)
      await this.updateFiles(f, false, changed);
    } catch (e) {
      f.discovery.error = `pack: ${errorText(e)}`;
    } finally {
      this.ready(f);
      const errors = [
        ...(f.discovery.error ? [`gbfs: ${f.discovery.error}`] : []),
        ...(f.rejected ? [`gbfs: ${f.rejected}`] : []),
        ...[...f.files].filter(([, s]) => s.error).map(([n, s]) => `${n}: ${s.error}`),
      ];
      const text = errors.join("; ");
      this.opts.store.setError(f.cfg.id, text || undefined);
      // a persistent error is logged once, not on every poll
      if (text !== f.logged) {
        this.opts.log?.(`[gbfs] ${f.cfg.id}: ${text || "ok again"}`);
        f.logged = text;
      }
    }
  }
}

const isNew = (s: FileState) => s.fetchedAt === undefined && s.failures === 0;

/** What each file becomes in a ParsedFeed. */
const PART_OF: Record<FeedFileName, Part> = {
  system_information: "systemInformation",
  vehicle_types: "vehicleTypes",
  station_information: "stationInformation",
  station_status: "stationStatus",
  vehicle_status: "vehicleStatus",
  free_bike_status: "vehicleStatus",
  geofencing_zones: "geofencingZones",
};

function dropFile(f: FeedState, name: FeedFileName): void {
  const part = PART_OF[name];
  f.parsed = { ...f.parsed };
  delete f.parsed[part];
  if (part === "stationStatus" || part === "vehicleStatus") {
    delete f.parsed[`${part}At`];
    delete f.parsed[`${part}TtlS`];
  }
  f.gone.add(part);
}

function errorText(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === "TimeoutError") return "timeout";
    return describeError(e).slice(0, 200);
  }
  return String(e).slice(0, 200);
}
