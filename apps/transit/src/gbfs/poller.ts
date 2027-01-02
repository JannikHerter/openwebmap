// Polls GBFS feeds: auto-discovery (gbfs.json) → the files we use, each on its own schedule.
//
// - A file is fetched again after its `ttl`, never sooner (and not before minIntervalS, 60 s).
//   Errors back off exponentially up to 15 min.
// - With idleIntervalS a feed is polled like that only while somebody plans near it (want()) and
//   hotS afterwards. The others are looked at every idleIntervalS: the store has to know where
//   they are. Then the files that say how many vehicles there are now come first, the ones that
//   hardly change (LIVE has the others) not before staticIntervalS.
// - hostGapMs lies between two requests to one host, except for the feeds somebody waits for.
// - Systems of one operator may list the same file (Ecovelo's 27 have one vehicle_types.json). It is
//   asked for once in its ttl, not once for each of them (ask()).
// - Conditional requests: If-None-Match with the ETag, else If-Modified-Since with
//   Last-Modified; a 304 keeps the parsed data. The validators of a response are kept only
//   once it parsed, so a broken file is fetched again in full instead of answered with 304.
//   Many servers never answer 304: a file with the same bytes as before counts as one.
// - Responses are capped (maxBytes) and time out (timeoutMs).
// - What it knows of each feed (when which file may be asked for again, its validators) goes to
//   remember() after every update: the next poller goes on from there (polling.ts).
// - File URLs from gbfs.json and redirect targets must pass feedUrlProblem() (./urls.ts: same
//   registrable domain as the configured URL, https, no IPs); redirects are followed by hand,
//   at most MAX_REDIRECTS.
// - A failing file keeps its last good data; the error is reported per feed in status() and
//   logged when it changes.
//   The store deletes station/vehicle status that is too old (MAX_STATUS_AGE_S). A 304 can't
//   bring it back: after a gap that long the file is asked for in full (forgetOld).
// - Several feeds at a time (concurrency, at most hostConcurrency from one publisher), after
//   the first round spread over minIntervalS; files of one feed are fetched one after another.
// - The files of a feed that changed go to the store packed (packed.ts), in one step. The
//   poller keeps nothing of them but the times, and nothing goes to the disk.

import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { describeError } from "@openwebmap/shared/errors";
import { namedCredits } from "@openwebmap/shared/transit-attribution";
import { bikeSettings, DUBLIN_RACKS, dublinStations } from "./bikes.ts";
import { MAX_STATUS_AGE_S, PARTS, type Part, packFeed } from "./packed.ts";
import { applyFile, FEED_FILES, type FeedFileName, parseDiscovery } from "./parse.ts";
import type { GbfsStore } from "./store.ts";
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
  /** What an earlier poller knew of the feeds (remember()), by id. */
  memory?: ReadonlyMap<string, FeedMemory>;
  remember?: (feedId: string, memory: FeedMemory) => void;
  /** Called with a feed's id before its files are parsed or packed, and without one after that. */
  parsing?: (feedId?: string) => void;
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
  /** The publisher sent changed rules we could not validate. */
  invalid?: true;
}

/** What the poller knows of a feed between two updates. Plain data: it goes from thread to thread. */
export interface FeedMemory {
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
  /** The error text last logged ("" = none). */
  logged: string;
}

interface FeedState extends FeedMemory {
  cfg: FeedConfig;
  host: string;
  /** Who waits for its live files (want()). */
  waiting: Array<() => void>;
}

const newMemory = (cfg: FeedConfig): FeedMemory => ({
  discovery: { url: cfg.url, failures: 0 },
  files: new Map(),
  parsed: {},
  gone: new Set(PARTS),
  hotUntil: 0,
  logged: "",
});

/** The memory of a feed that is to be left alone until then (ms). */
export function leftOut(
  cfg: FeedConfig,
  memory: FeedMemory | undefined,
  until: number,
): FeedMemory {
  const m = memory ?? newMemory(cfg);
  const wait = (s: FileState): FileState => ({ ...s, retryAt: until, failures: s.failures + 1 });
  return {
    ...m,
    discovery: wait(m.discovery),
    files: new Map([...m.files].map(([name, s]) => [name, wait(s)])),
  };
}

/** The last answer for one address. */
interface Shared {
  answer: Promise<Fetched>;
  /** What it was asked with: a 304 says something only to those who have the same. */
  etag?: string;
  lastModified?: string;
  /** When it came, and until when nobody asks again (ms). */
  at: number;
  until: number;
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
/** Without one of these it isn't known where a vehicle may be left, or what kind it is. */
const RULES = new Set<FeedFileName>([
  "vehicle_types",
  "station_information",
  "station_status",
  "geofencing_zones",
]);
/** The files that systems share, small enough to keep for the others. */
const SHARED = new Set<FeedFileName>(["system_information", "vehicle_types"]);
const MAX_SHARED_CHARS = 64 * 1024;
const MAX_REDIRECTS = 5;
/** The store deletes a status a little early (DROP_EVERY_S), and an answer takes its time. */
const FORGET_MARGIN_S = 30;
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
 * Before a station/vehicle status is asked for: whether the store may have deleted it by the time the
 * answer is here. Then "not modified" is no answer.
 */
function forgetOld(s: FileState, now: number, timeoutMs: number): void {
  if (s.fetchedAt === undefined) return;
  if (now - s.fetchedAt < (MAX_STATUS_AGE_S - FORGET_MARGIN_S) * 1000 - timeoutMs) return;
  delete s.etag;
  delete s.lastModified;
  delete s.digest;
}

/** What we send as a header, and to whom. */
export interface HeaderValue {
  origin: string;
  value: string;
}

/**
 * The value of a header a feed asks for, if we have one and it is meant for this publisher. A value
 * that can't be sent counts as none, without quoting it: fetch would put it into its error.
 */
function headerFor(headers: Record<string, HeaderValue>, name: string, url: URL) {
  const known = Object.hasOwn(headers, name) ? headers[name] : undefined;
  if (known?.origin !== url.origin) return undefined;
  return /^[\x21-\x7e]+$/.test(known.value) ? known.value : undefined;
}

/**
 * Reads and validates the feed list (scripts/data/sharing-feeds.py json). `headers`: the values
 * we have for the headers that feeds ask for, by name.
 */
export async function loadFeedList(
  path: string,
  headers?: Record<string, HeaderValue>,
): Promise<FeedConfig[]> {
  const json: unknown = JSON.parse(await readFile(path, "utf8"));
  return validateFeedList(json, headers);
}

export function validateFeedList(
  json: unknown,
  headers: Record<string, HeaderValue> = {},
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
    if (o?.systemId !== undefined) feed.bikes = bikeSettings(o);
    if (o?.ownName === true && typeof o.name === "string" && o.name) feed.name = o.name;
    if (o?.docks === true) feed.docks = true;
    if (typeof o?.every === "number" && o.every >= 60) feed.everyS = o.every;
    if (o?.header !== undefined) {
      // without its header the publisher doesn't want to be asked at all
      const name = String(o.header);
      const value = headerFor(headers, name, u);
      if (!value) return [];
      feed.headers = { [name]: value };
    }
    const credit = namedCredits([o?.credit])[0];
    if (credit) feed.credit = credit;
    if (typeof o?.country === "string") feed.country = o.country;
    return [feed];
  });
}

type Hooks = "memory" | "remember" | "parsing" | "log";

class NotModified {}
class Gone extends Error {}

export class GbfsPoller {
  private readonly opts: Required<Omit<GbfsPollerOptions, Hooks>> & Pick<GbfsPollerOptions, Hooks>;
  private readonly feeds = new Map<string, FeedState>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  /** Feeds being updated. */
  private readonly running = new Map<FeedState, Promise<void>>();
  /** Feeds that may still be started before the next tick, not counting new ones. */
  private budget = 0;
  /** When the next request may go to a host (ms). */
  private readonly hostNext = new Map<string, number>();
  private readonly shared = new Map<string, Shared>();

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
      // the largest real file is 4.5 MB (nextbike's zones in Zürich)
      maxBytes: 8 * 1024 * 1024,
      // a thousand feeds need ~20 at 0.2–0.5 s per file; always more than one host may take
      concurrency: Math.min(32, Math.max(8, Math.ceil(opts.feeds.length / 32))),
      hostConcurrency: 4,
      tickMs: 1000,
      ...opts,
    };
    for (const cfg of opts.feeds) {
      this.feeds.set(cfg.id, {
        ...(opts.memory?.get(cfg.id) ?? newMemory(cfg)),
        cfg,
        host: new URL(cfg.url).host,
        waiting: [],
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
    delete s.invalid;
  }

  private failed(s: FileState, e: unknown, minimumS = 0): void {
    s.failures++;
    const backoff = Math.min(MAX_BACKOFF_S, this.opts.minIntervalS * 2 ** (s.failures - 1));
    s.retryAt = this.opts.now() + Math.max(backoff, minimumS) * 1000;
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

  /** get(), or another feed's answer for the same address while that is within its ttl. */
  private async ask(s: FileState, f: FeedState, name: FeedFileName): Promise<Fetched> {
    if ((!SHARED.has(name) && s.url !== DUBLIN_RACKS) || f.cfg.headers)
      return this.get(s, f, LIVE.has(name));
    const now = this.opts.now();
    for (const [url, o] of this.shared) if (o.until <= now) this.shared.delete(url);
    const { etag, lastModified } = s;
    const known = this.shared.get(s.url);
    if (known) {
      try {
        return await known.answer;
      } catch (e) {
        const same = known.etag === etag && known.lastModified === lastModified;
        if (!(e instanceof NotModified) || same) throw e;
      }
    }
    const o: Shared = {
      answer: this.get(s, f),
      ...(etag && { etag }),
      ...(lastModified && { lastModified }),
      at: now,
      until: Number.POSITIVE_INFINITY,
    };
    this.shared.set(s.url, o);
    let chars = 0;
    try {
      const res = await o.answer;
      chars = res.text.length;
      return res;
    } finally {
      o.at = this.opts.now();
      o.until =
        chars > MAX_SHARED_CHARS && s.url !== DUBLIN_RACKS
          ? 0
          : o.at + this.opts.minIntervalS * 1000;
    }
  }

  /** Keeps the answer for the others as long as its ttl says, now that it is parsed. */
  private keepShared(s: FileState): void {
    const o = this.shared.get(s.url);
    if (o?.until)
      o.until = o.at + Math.max(this.opts.minIntervalS, Math.min(s.ttlS ?? 0, MAX_TTL_S)) * 1000;
  }

  /**
   * GET with conditional headers, size cap and timeout; redirects only to URLs allowed for the
   * feed. Throws NotModified on 304.
   */
  private async get(s: FileState, f: FeedState, live = false): Promise<Fetched> {
    await this.turn(f);
    if (live) forgetOld(s, this.opts.now(), this.opts.timeoutMs);
    const headers: Record<string, string> = {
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
      // what the header says is for this publisher's server, not for others on its domain
      if (f.cfg.headers && new URL(url).origin !== new URL(f.cfg.url).origin)
        throw new Error("a feed with a header has a file on another server");
      res = await this.opts.fetch(url, { headers, signal, redirect: "manual" });
      if (!REDIRECT.has(res.status)) break;
      await res.body?.cancel();
      if (s.url === DUBLIN_RACKS) throw new Error("redirect from public cycle stands");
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

  private async updateDiscovery(f: FeedState): Promise<void> {
    const d = f.discovery;
    try {
      const r = await this.get(d, f);
      const file = parseDiscovery(parseJson(r.text));
      if (file.data.feeds.size === 0) throw new Error("discovery lists no files");
      // free_bike_status only when there is no vehicle_status (MOTIS tries 3.x first)
      const urls = new Map<FeedFileName, string>();
      const rules = new Set<string>();
      const bikes = f.cfg.bikes;
      if (bikes) {
        for (const part of [
          "systemInformation",
          "vehicleTypes",
          "stationInformation",
          "stationStatus",
        ])
          rules.add(part);
        if (bikes.dublinRacks) rules.add("geofencingZones");
      }
      const rejected: string[] = [];
      for (const name of FEED_FILES) {
        // The docked fleets also list some of the same bikes individually.
        if (
          bikes &&
          !bikes.freeBikes &&
          !bikes.dublinRacks &&
          (name === "vehicle_status" || name === "free_bike_status")
        )
          continue;
        if (bikes?.dublinRacks && name === "station_information") {
          urls.set(name, DUBLIN_RACKS);
          continue;
        }
        const url = file.data.feeds.get(name);
        if (!url) continue;
        // (also one we mustn't fetch: its rules are missing all the same)
        if (RULES.has(name)) rules.add(PART_OF[name]);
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
      f.parsed = { ...f.parsed, rules: [...rules] };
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
      let received = false;
      try {
        const res = await this.ask(s, f, name);
        received = true;
        const digest = hash("sha1", res.text);
        if (digest === s.digest) {
          keepValidators(s, res);
          throw new NotModified();
        }
        const fetchedAt = this.opts.now();
        this.opts.parsing?.(f.cfg.id);
        const json = parseJson(res.text);
        const root = s.url === DUBLIN_RACKS ? dublinStations(json) : json;
        const r = applyFile(f.parsed, name, root, fetchedAt, f.cfg);
        this.opts.parsing?.();
        keepValidators(s, res);
        f.parsed = r.feed;
        s.digest = digest;
        s.ttlS = r.ttlS;
        s.lastUpdated = r.lastUpdated;
        this.succeeded(s);
        this.keepShared(s);
        changed = true;
      } catch (e) {
        if (e instanceof NotModified) {
          const now = this.opts.now();
          const at = Math.min(now, s.lastUpdated ?? now);
          if (name === "station_status") f.parsed = { ...f.parsed, stationStatusAt: at };
          else if (live) f.parsed = { ...f.parsed, vehicleStatusAt: at };
          this.succeeded(s);
          this.keepShared(s);
          changed = true;
          continue;
        }
        this.opts.parsing?.();
        if (this.abort.signal.aborted) break;
        if (
          received &&
          f.cfg.bikes &&
          (name === "system_information" || name === "geofencing_zones")
        ) {
          // A changed identity, licence or broken geofence must not leave the old
          // rules in force while the next poll brings new bikes.
          s.invalid = true;
          changed = true;
        }
        this.failed(s, e, f.cfg.bikes ? f.cfg.everyS : undefined);
        // moved? gbfs.json says where to
        if (live && s.failures === 1 && e instanceof Gone) delete f.discovery.fetchedAt;
      }
    }
    if (!changed) return;
    if (f.cfg.bikes) {
      f.parsed.unverified = !!(
        f.files.get("system_information")?.invalid || f.files.get("geofencing_zones")?.invalid
      );
    }
    this.opts.parsing?.(f.cfg.id);
    const { parts, times } = packFeed(f.parsed);
    this.opts.parsing?.();
    f.parsed = times;
    // (what is listed but couldn't be read isn't gone: the store may have it from before)
    const listed = new Set([...f.files.keys()].map((name) => PART_OF[name]));
    for (const part of f.gone) if (!listed.has(part)) parts[part] ??= null;
    f.gone.clear();
    this.opts.store.update(f.cfg.id, { parts, times });
  }

  private async updateFeed(f: FeedState): Promise<void> {
    try {
      const before = f.files.size;
      const rules = f.parsed.rules?.join();
      if (before) await this.updateFiles(f, true);
      this.ready(f);
      let changed = false;
      if (this.dueAt(f, f.discovery, false) <= this.opts.now() && !this.abort.signal.aborted) {
        await this.updateDiscovery(f);
        changed = f.files.size !== before || f.parsed.rules?.join() !== rules;
      }
      // (all of them: discovery may have named new live ones)
      await this.updateFiles(f, false, changed);
    } catch (e) {
      this.opts.parsing?.();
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
      const { cfg: _, host: _h, waiting: _w, ...memory } = f;
      this.opts.remember?.(f.cfg.id, memory);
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
  if (part === "stationStatus" || part === "vehicleStatus") delete f.parsed[`${part}At`];
  f.gone.add(part);
}

function errorText(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === "TimeoutError") return "timeout";
    return describeError(e).slice(0, 200);
  }
  return String(e).slice(0, 200);
}
