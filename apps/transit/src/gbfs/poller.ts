// Polls GBFS feeds: auto-discovery (gbfs.json) → the files we use, each on its own schedule.
//
// - A file is fetched again after its `ttl`, but never sooner than minIntervalS (60 s) and
//   at the latest after maxIntervalS. Errors back off exponentially up to 15 min.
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
import { describeError } from "@openwebmap/shared/errors";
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
  maxIntervalS?: number;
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
  nextAt: number;
  failures: number;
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
  /** The error text last logged ("" = none). */
  logged: string;
}

interface Fetched {
  text: string;
  etag?: string;
  lastModified?: string;
}

const MAX_BACKOFF_S = 900;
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

/** Reads and validates the feed list: [{"id": "...", "url": "https://..."}]. */
export async function loadFeedList(path: string): Promise<FeedConfig[]> {
  const json: unknown = JSON.parse(await readFile(path, "utf8"));
  return validateFeedList(json);
}

export function validateFeedList(json: unknown): FeedConfig[] {
  if (!Array.isArray(json)) throw new Error("feed list: expected an array");
  const seen = new Set<string>();
  return json.map((f, i) => {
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
    return { id, url: u.href };
  });
}

class NotModified {}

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

  constructor(opts: GbfsPollerOptions) {
    this.opts = {
      fetch: globalThis.fetch,
      now: Date.now,
      minIntervalS: 60,
      maxIntervalS: 3600,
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
        discovery: { url: cfg.url, nextAt: 0, failures: 0 },
        files: new Map(),
        parsed: {},
        gone: new Set(PARTS),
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

  /** Starts due feeds as far as the budget goes, and again whenever one is done. */
  private fill(): void {
    if (!this.timer) return;
    this.startSome(this.due(), (f) => {
      if (f.discovery.nextAt === 0) return true; // all are new at first: they don't wait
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

  /** The feeds with a due file, the one waiting longest first. */
  private due(): FeedState[] {
    const now = this.opts.now();
    const dueAt = (f: FeedState) =>
      Math.min(f.discovery.nextAt, ...[...f.files.values()].map((s) => s.nextAt));
    return [...this.feeds.values()]
      .filter((f) => !this.running.has(f) && dueAt(f) <= now)
      .sort((a, b) => dueAt(a) - dueAt(b));
  }

  /** Starts as many of the feeds as may run now and takes them off the list. */
  private startSome(due: FeedState[], mayStart: (f: FeedState) => boolean = () => true): void {
    for (let i = 0; i < due.length && this.running.size < this.opts.concurrency; ) {
      const f = due[i] as FeedState;
      let sameHost = 0;
      for (const o of this.running.keys()) if (o.host === f.host) sameHost++;
      // (a busy host's feeds don't use up the budget: the others get their turn)
      if (sameHost >= this.opts.hostConcurrency || !mayStart(f)) {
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

  private schedule(s: FileState, ok: boolean): void {
    const { minIntervalS, maxIntervalS } = this.opts;
    if (ok) {
      s.failures = 0;
      const ttl = Math.min(maxIntervalS, Math.max(minIntervalS, s.ttlS ?? 0));
      s.nextAt = this.opts.now() + ttl * 1000;
    } else {
      s.failures++;
      const backoff = Math.min(MAX_BACKOFF_S, minIntervalS * 2 ** (s.failures - 1));
      s.nextAt = this.opts.now() + backoff * 1000;
    }
  }

  /**
   * GET with conditional headers, size cap and timeout; redirects only to URLs allowed for the
   * feed configured as `feedUrl`. Throws NotModified on 304.
   */
  private async get(s: FileState, feedUrl: string): Promise<Fetched> {
    const headers: Record<string, string> = {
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
      const problem = feedUrlProblem(feedUrl, next);
      if (problem) throw new Error(`redirect not followed: ${problem}`);
      url = next;
    }
    if (res.status === 304) {
      await res.body?.cancel();
      throw new NotModified();
    }
    if (!res.ok) {
      await res.body?.cancel();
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
      const r = await this.get(d, f.cfg.url);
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
        if (!old || old.url !== url) f.files.set(name, { url, nextAt: 0, failures: 0 });
      }
      if (rejected.length > 0) f.rejected = `file URLs not allowed: ${rejected.join(", ")}`;
      else delete f.rejected;
      delete d.error;
      this.schedule(d, true);
    } catch (e) {
      if (e instanceof NotModified) {
        delete d.error;
        this.schedule(d, true);
        return;
      }
      d.error = errorText(e);
      this.schedule(d, false);
    }
  }

  private async updateFeed(f: FeedState): Promise<void> {
    let changed = false;
    try {
      const before = f.files.size;
      if (f.discovery.nextAt <= this.opts.now()) {
        await this.updateDiscovery(f);
        changed = f.files.size !== before;
      }
      for (const name of FEED_FILES) {
        const s = f.files.get(name);
        if (!s || s.nextAt > this.opts.now() || this.abort.signal.aborted) continue;
        try {
          const res = await this.get(s, f.cfg.url);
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
          s.fetchedAt = fetchedAt;
          delete s.error;
          this.schedule(s, true);
          changed = true;
        } catch (e) {
          if (e instanceof NotModified) {
            const now = this.opts.now();
            s.fetchedAt = now;
            const at = Math.min(now, s.lastUpdated ?? now);
            if (name === "station_status") f.parsed = { ...f.parsed, stationStatusAt: at };
            if (name === "vehicle_status" || name === "free_bike_status") {
              f.parsed = { ...f.parsed, vehicleStatusAt: at };
            }
            delete s.error;
            this.schedule(s, true);
            changed = true;
            continue;
          }
          if (this.abort.signal.aborted) break;
          s.error = errorText(e);
          this.schedule(s, false);
        }
      }
      if (changed) {
        const { parts, times } = packFeed(f.parsed);
        f.parsed = times;
        for (const part of f.gone) parts[part] ??= null;
        f.gone.clear();
        this.opts.store.update(f.cfg.id, { parts, times });
      }
    } catch (e) {
      f.discovery.error = `pack: ${errorText(e)}`;
    } finally {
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
