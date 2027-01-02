// Relays the realtime feeds (GTFS-RT) to MOTIS (docs/data-sources/transit.md#realtime).
//
// MOTIS fetches every realtime URL each update_interval (60 s), all at the same moment and
// without conditional requests. OpenOV answers that with "429 Too Many Requests" for some of
// them (an HTML page), which MOTIS reads as a broken feed: that feed's delays are gone until
// the next minute's fetch works. MOTIS fetches the feeds from here instead:
//
// - The feeds of one host are fetched one after another, each at most every minIntervalS. The
//   gap between two of them is the publisher's (hostGaps, scripts/data/transit-hosts.json:
//   OpenOV refuses more than one in 30 s). A host without one gets minIntervalS shared among
//   its feeds, at most hostGapS: the 132 of France's proxy are all a minute or two old, not an
//   hour. Of the feeds that are due, the one asked least recently goes first.
// - After an error the feed waits longer (doubling up to maxBackoffS). The whole host does
//   when it says "too many requests" or when most of its feeds fail in a row: one operator's
//   broken feed doesn't hold up the others behind the same proxy.
// - maxParallel hosts are asked at once, and their responses stay under maxLoadingBytes together:
//   they are what is held in memory.
// - Conditional requests (If-None-Match / If-Modified-Since); a 304 confirms the copy.
// - A response replaces the copy only when it is a GTFS-RT FeedMessage (feedMessageProblem).
// - A delay that would move a trip to another day or by hours is left out of the copy (plausible).
// - MOTIS gets the last good copy, or 503 when the publisher hasn't confirmed it for
//   maxAgeS (no delays then, rather than old ones). A feed that is slow to change (the DE
//   alerts mirror rewrites its file every ~10 min) stays served as long as it is confirmed.
// - The copies are files, compressed (to a fifth: they are written again every minute), and go
//   to MOTIS as a stream: 40 feeds are ~130 MB, and MOTIS asks for all of them at once.
// - They outlive a restart (restore()): asking every publisher again takes about a minute, and
//   a feed that gets 503 has no delays until MOTIS asks again. A copy from before the restart is
//   only served while it is at most restoredMaxAgeS old, by the feed's own timestamp too. The
//   file alone says what is needed: its name the feed and its URL, its time (mtime) when the
//   publisher last confirmed it.

import { createHash } from "node:crypto";
import { accessSync, createReadStream, mkdirSync, constants as modes } from "node:fs";
import { readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline, Readable } from "node:stream";
import { promisify } from "node:util";
import { constants, createZstdDecompress, zstdCompress, zstdDecompress } from "node:zlib";
import { describeError } from "@openwebmap/shared/errors";
import { validateFeedList } from "./gbfs/poller.ts";

import { feedMessageProblem, field, fields, int32 } from "./gtfs-rt.ts";
import { checkedCalls, type RtIndex } from "./rt-calls.ts";
import { foli, foliRoutes } from "./rt-foli.ts";
import { notices } from "./rt-notices.ts";

export { feedMessageProblem } from "./gtfs-rt.ts";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

const adapters = [
  "calls",
  "renfe",
  "renumbered",
  "running",
  "delfi",
  "entur",
  "entur-alerts",
  "alerts",
  "avl",
  "foli",
  "foli-alerts",
  "pid",
] as const;
type Adapter = (typeof adapters)[number];
export interface RtFeed {
  adapter?: Adapter;
  /** Joined to the two Föli feeds by the relay, never read from configuration. */
  foliRoutes?: Map<string, string>;
  id: string;
  url: string;
}

export interface RtRelayOptions {
  feeds: RtFeed[];
  prepare?: (cfg: RtFeed, raw: Uint8Array, now: number) => Promise<ReturnType<typeof prepareRt>>;
  enturClient?: string;
  userAgent: string;
  /** Folder for the copies, for this relay alone. */
  dir: string;
  fetch?: typeof fetch;
  /** ms since epoch; default Date.now */
  now?: () => number;
  /** A feed is fetched at most this often. */
  minIntervalS?: number;
  /** Between two requests to the same host, at most (a host with many feeds: less). */
  hostGapS?: number;
  /**
   * The gap of single hosts, by host name. Undefined (an import from before the list): every
   * host gets hostGapS, for one of them may need it.
   */
  hostGaps?: Record<string, number> | undefined;
  /** Longest pause for a host after errors in a row. */
  maxBackoffS?: number;
  /** A copy the publisher hasn't confirmed (200 or 304) for this long isn't served. */
  maxAgeS?: number;
  /** A copy from before a restart is only served up to this age (see restore()). */
  restoredMaxAgeS?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** The responses being downloaded, all together: a feed that would go over it tries again later. */
  maxLoadingBytes?: number;
  /** Hosts asked at the same time. */
  maxParallel?: number;
  /** How often start() checks for due feeds. */
  tickMs?: number;
  log?: (msg: string) => void;
}

interface FeedState {
  cfg: RtFeed;
  /** Same URL as this one. Only the first is in the host's queue. */
  others: FeedState[];
  expires?: number;
  host: string;
  /** The copy's file name: of this feed at this URL. */
  name: string;
  /** Size of the copy (unpacked); undefined: there is none. */
  bytes?: number;
  etag?: string;
  lastModified?: string;
  /** Last 200 or 304 from the publisher. */
  confirmedAt?: number;
  /** Set while the copy is one from before the restart: not served after this. */
  restoredUntil?: number;
  /** Last 200 with a new copy. */
  changedAt?: number;
  /** The copy's header timestamp (ms). */
  feedTime?: number;
  attemptedAt?: number;
  /** Not asked before this, after errors in a row (`failures`). */
  nextAt: number;
  failures: number;
  error?: string;
  ok: number;
  failed: number;
  /** The error text last logged ("" = none). */
  logged: string;
}

interface HostState {
  feeds: FeedState[];
  gapS: number;
  /** Whether the gap is the publisher's own: then it counts from the end of a request. */
  ownGap: boolean;
  nextAt: number;
  failures: number;
  busy: boolean;
}

export type RtAnswer = { status: 200; file: string; lastModified?: string } | { status: 404 | 503 };

/** The copy in an answer's file. */
export function readCopy(file: string): ReadableStream<Uint8Array> {
  // (an error reaches the reader through the stream it reads)
  const out = pipeline(createReadStream(file), createZstdDecompress(), () => {});
  return Readable.toWeb(out) as ReadableStream<Uint8Array>;
}

/** The files a relay writes; it leaves any other file in its folder alone. */
const COPY_NAME = /\.pb\.zst(\.tmp)?$/;

/**
 * The folder for a relay's copies: `wanted`, or `fallback` when that is empty or can't be
 * written (a mount Docker made as root): then the copies are lost with the container.
 */
export function copiesDir(wanted: string, fallback: string, log?: (msg: string) => void): string {
  if (!wanted) return fallback;
  try {
    mkdirSync(wanted, { recursive: true });
    accessSync(wanted, modes.R_OK | modes.W_OK | modes.X_OK);
    return wanted;
  } catch (e) {
    log?.(`GTFS-RT: ${(e as Error).message}: copies in ${fallback}, lost with the container`);
    return fallback;
  }
}

/** Reads and validates the feed list: [{"id": "...", "url": "https://..."}]. */
export async function loadRtFeedList(path: string): Promise<RtFeed[]> {
  const json = JSON.parse(await readFile(path, "utf8"));
  return validateFeedList(json).map((feed, i) => {
    const adapter = json[i].adapter;
    if (adapter === undefined) return feed;
    if (!adapters.includes(adapter)) throw new Error(`unknown realtime adapter for ${feed.id}`);
    return { ...feed, adapter };
  });
}

/** Reads the publishers' gaps: {"gtfs.openov.nl": 30} (undefined without the file). */
export async function loadRtHostGaps(path: string): Promise<Record<string, number> | undefined> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const gaps = Object.entries(json ?? {});
  for (const [host, gap] of gaps)
    if (typeof gap !== "number" || !(gap >= MIN_GAP_S))
      throw new Error(`realtime gaps: ${host}: expected at least ${MIN_GAP_S} s`);
  return Object.fromEntries(gaps);
}

/** Never less between two requests to one host. */
const MIN_GAP_S = 0.2;

/** No bus leaves that early: the vehicle has a later trip already, or the feed is wrong (transit.md#delays-that-cant-be-right). */
const TOO_EARLY_S = -3600;
/** Later than this it's another day's trip. Trains can be hours late. */
const TOO_LATE_S = 12 * 3600;
/** GTFS-RT's TripDescriptor.ScheduleRelationship */
const CANCELED = 3;

/** Whether MOTIS may have the trip_update in buf[from, to). */
function plausibleTrip(
  buf: Uint8Array,
  from: number,
  to: number,
  at: number,
  adapter?: Adapter,
): boolean {
  let dated = false;
  const national = adapter === "delfi" || adapter === "entur";
  let relationship = 0;
  let previous = -1;
  let good = true;
  fields(buf, from, to, (num, wire, start, end) => {
    if (adapter && num === 4 && wire === 0 && (start < at - 300 || start > at + 60)) good = false;
    if (wire !== 2) return;
    if (num === 1)
      fields(buf, start, end, (n, w, a, b) => {
        if (n === 3 && w === 2 && b > a) {
          dated = true;
          if (national) {
            const day = Buffer.from(buf.subarray(a, b)).toString();
            const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
            const midnight = Date.parse(date);
            if (
              !/^\d{8}$/.test(day) ||
              !Number.isFinite(midnight) ||
              new Date(midnight).toISOString().slice(0, 10) !== date ||
              midnight < at * 1000 - 2 * 86400000
            )
              good = false;
          }
        }
        if (n === 4 && w === 0) relationship = a;
      });
    if (num === 2) {
      let sequence = -1;
      fields(buf, start, end, (n, w, a, b) => {
        if (n === 1 && w === 0) sequence = a;
        if ((n !== 2 && n !== 3) || w !== 2) return; // arrival, departure
        fields(buf, a, b, (k, kind, _value, until) => {
          // DELFI's absolute times can differ from the schedule by a day.
          // Only use the national feeds' explicit deviations and dated cancellations.
          if (national && k === 2 && kind === 0) good = false;
          if (k !== 1 || kind !== 0) return;
          const delay = int32(buf, until);
          if (delay < TOO_EARLY_S || delay > TOO_LATE_S) good = false;
        });
      });
      if (national && sequence <= previous) good = false;
      previous = sequence;
    }
  });
  if (national) return dated && good && (relationship === 0 || relationship === CANCELED);
  // (a cancelled trip stays cancelled, whatever its delay)
  return good || relationship === CANCELED;
}

/**
 * The (checked) feed without the trips whose delay can't be right: rather no delay than a bus that is missing in
 * the search. (MOTIS itself finds the day of a trip without a date, scripts/data/transit-motis/nigiri-days.patch.)
 * `at`: the feed's timestamp, ms.
 */
export function plausible(buf: Uint8Array, at: number, adapter?: Adapter): Uint8Array {
  const kept: Uint8Array[] = [];
  let from = 0; // of what is kept
  let pos = 0; // of the field
  fields(buf, 0, buf.length, (num, wire, start, end) => {
    if (num === 2 && wire === 2) {
      let good = true;
      fields(buf, start, end, (n, w, a, b) => {
        if (adapter === "entur-alerts" && (n === 3 || n === 4)) good = false;
        if (adapter === "alerts") {
          if (n === 3 || n === 4) good = false;
          if (n === 5 && w === 2) {
            // GO Hub may also carry network-wide or unrelated messages. The imported
            // timetable merges identical trips, so never accept trip selectors here.
            let scoped = false;
            fields(buf, a, b, (key, wire, v, end) => {
              if (key !== 5 || wire !== 2) return;
              fields(buf, v, end, (k, kind, x, y) => {
                if (k === 4) good = false;
                if ((k === 2 || k === 5) && kind === 2 && x < y) scoped = true;
              });
            });
            if (!scoped) good = false;
          }
        }
        if (n === 3 && w === 2 && !plausibleTrip(buf, a, b, at / 1000, adapter)) good = false;
      });
      if (!good) {
        if (pos > from) kept.push(buf.subarray(from, pos));
        from = end;
      }
    }
    pos = end;
  });
  if (from === 0) return buf;
  kept.push(buf.subarray(from));
  return Buffer.concat(kept);
}

/** DELFI sometimes gives an unrelated station as the new platform. Its numbered
 * calls are from the advertised timetable release. Use only those sequences,
 * leaving the scheduled platforms alone. Keep the original delays and skips. */
function scheduledPlatforms(buf: Uint8Array, version?: string) {
  let matches = false;
  const out: Uint8Array[] = [];
  fields(buf, 0, buf.length, (n, w, a, b) => {
    if (w !== 2) return;
    if (n === 1) {
      fields(buf, a, b, (key, wire, v, end) => {
        if (key === 4 && wire === 2)
          matches = !!version && Buffer.from(buf.subarray(v, end)).toString() === version;
      });
      out.push(field(1, buf.subarray(a, b)));
    }
    if (n !== 2) return;
    const entity: Uint8Array[] = [];
    fields(buf, a, b, (key, wire, v, end) => {
      if (wire !== 2) return;
      if (key === 1) entity.push(field(1, buf.subarray(v, end)));
      if (key !== 3) return;
      const trip: Uint8Array[] = [];
      fields(buf, v, end, (k, kind, x, y) => {
        if (kind !== 2) return;
        if (k === 1) trip.push(field(1, buf.subarray(x, y)));
        if (k !== 2) return;
        let pos = x;
        const call: Uint8Array[] = [];
        fields(buf, x, y, (i, _, _value, until) => {
          if (i !== 4) call.push(buf.subarray(pos, until));
          pos = until;
        });
        trip.push(field(2, call));
      });
      entity.push(field(3, trip));
    });
    if (entity.length === 2) out.push(field(2, entity));
  });
  if (!matches) throw new Error("DELFI timetable version mismatch");
  return Buffer.concat(out);
}

export function prepareRt(cfg: RtFeed, raw: Uint8Array, now: number, index?: RtIndex) {
  const { adapter, id } = cfg;
  const feed = id.replace(/-\d+$/, "");
  if (adapter === "foli" || adapter === "foli-alerts") {
    if (!index || !cfg.foliRoutes) throw new Error("no Föli index");
    const { body, expires } = foli(
      raw,
      adapter === "foli-alerts",
      Math.floor(now / 1000),
      index,
      feed,
      cfg.foliRoutes,
    );
    const { problem, timestamp } = feedMessageProblem(body);
    if (problem) throw new Error(problem);
    return { body, timestamp, expires: expires * 1000 };
  }
  const xml = adapter === "pid" || adapter === "avl";
  if (xml) {
    if (!index) throw new Error("no realtime index");
    raw = notices(raw, adapter === "pid", Math.floor(now / 1000), (name) =>
      index.route(feed, name),
    );
  }
  const { problem, timestamp } = feedMessageProblem(raw);
  if (problem) throw new Error(problem);
  const at = timestamp === undefined ? now : timestamp * 1000;
  // Alerts can stand for days. Confirming a frozen forecast (including 304)
  // can never make it fresh again.
  const trips = adapter && !xml && adapter !== "alerts" && adapter !== "entur-alerts";
  if (trips && (!timestamp || at < now - 300000 || at > now + 60000))
    throw new Error("stale or missing prediction timestamp");
  let body: Uint8Array;
  if (
    adapter === "calls" ||
    adapter === "renfe" ||
    adapter === "running" ||
    adapter === "renumbered"
  ) {
    if (!index) throw new Error("no realtime index");
    body = checkedCalls(raw, at / 1000, feed, index, adapter);
  } else {
    body = plausible(raw, at, adapter);
    if (adapter === "delfi") body = scheduledPlatforms(body, index?.version(feed));
  }

  return { body, timestamp, expires: trips ? at + 300000 : undefined };
}

class NotModified {}
/** The host refuses us, not this feed only. */
class TooMany extends Error {}
/** The response doesn't fit in maxLoadingBytes: not the host's fault. */
class NoRoom extends Error {}

export class RtRelay {
  private readonly opts: Required<Omit<RtRelayOptions, "log" | "hostGaps" | "prepare">> &
    Pick<RtRelayOptions, "log" | "hostGaps" | "prepare">;
  private readonly feeds = new Map<string, FeedState>();
  private routes?: { map: Map<string, string>; until: number };
  private readonly hosts = new Map<string, HostState>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  /** Requests under way (one per host at most), for stop(). */
  private readonly running = new Set<Promise<void>>();
  /** Bytes of the responses being read. */
  private loading = 0;

  constructor(opts: RtRelayOptions) {
    this.opts = {
      enturClient: "openwebmap-transit",
      fetch: globalThis.fetch,
      now: Date.now,
      minIntervalS: 60,
      hostGapS: 30,
      maxBackoffS: 300,
      maxAgeS: 600,
      restoredMaxAgeS: 300,
      timeoutMs: 30_000,
      maxBytes: 64 * 1024 * 1024, // OpenOV's largest feed is ~6.5 MB
      maxLoadingBytes: 128 * 1024 * 1024,
      maxParallel: 8,
      tickMs: 1000,
      ...opts,
    };
    mkdirSync(opts.dir, { recursive: true });
    const urls = new Map<string, FeedState>();
    for (const cfg of opts.feeds) {
      const host = new URL(cfg.url).host;
      // (validateFeedList allows only ids that are file names; the URL's hash: a feed list from
      // a new import may give the id to another feed)
      const url = createHash("sha256").update(cfg.url).digest("hex").slice(0, 12);
      const name = `${cfg.id}.${url}.pb.zst`;
      const feed: FeedState = {
        cfg,
        others: [],
        host,
        name,
        nextAt: 0,
        failures: 0,
        ok: 0,
        failed: 0,
        logged: "",
      };
      this.feeds.set(cfg.id, feed);
      const same = urls.get(cfg.url);
      if (same) {
        same.others.push(feed);
        continue;
      }
      urls.set(cfg.url, feed);
      const h = this.hosts.get(host);
      if (h) h.feeds.push(feed);
      else
        this.hosts.set(host, {
          feeds: [feed],
          gapS: 0,
          ownGap: false,
          nextAt: 0,
          failures: 0,
          busy: false,
        });
    }
    const { hostGaps, hostGapS, minIntervalS } = this.opts;
    for (const [host, h] of this.hosts) {
      const own = hostGaps ? hostGaps[host] : hostGapS;
      h.ownGap = own !== undefined;
      h.gapS = own ?? Math.max(MIN_GAP_S, Math.min(hostGapS, minIntervalS / h.feeds.length));
    }
  }

  /**
   * Takes over the copies an earlier run left in the folder, before start(), and deletes the
   * rest of them (too old, broken, feeds that are no longer in the list, half-written files).
   * Returns how many are served again. Never fails: without the copies the relay only has to ask
   * for all feeds first.
   */
  async restore(): Promise<number> {
    const failed = (e: Error) => this.opts.log?.(`GTFS-RT: copies of before: ${e.message}`);
    const feeds = new Map([...this.feeds.values()].map((f) => [f.name, f]));
    let restored = 0;
    const names = await readdir(this.opts.dir).catch((e: Error) => {
      failed(e);
      return [];
    });
    // (one after another: each is unpacked in memory)
    for (const name of names) {
      if (!COPY_NAME.test(name)) continue;
      const f = feeds.get(name);
      if (f && (await this.restoreCopy(f).catch(() => false))) restored++;
      else await rm(join(this.opts.dir, name), { force: true }).catch(failed);
    }
    return restored;
  }

  /** Whether the feed's file is a copy that can still be served (then it is). */
  private async restoreCopy(f: FeedState): Promise<boolean> {
    const { now, maxBytes, restoredMaxAgeS } = this.opts;
    const file = this.fileOf(f);
    const confirmedAt = Math.round((await stat(file)).mtimeMs);
    const age = now() - confirmedAt;
    if (age < 0 || age > restoredMaxAgeS * 1000) return false;
    // the publisher isn't asked sooner than without the restart, whatever the copy is worth
    f.attemptedAt = confirmedAt;
    const h = this.hosts.get(f.host);
    if (h) h.nextAt = Math.max(h.nextAt, confirmedAt + h.gapS * 1000);

    // A copy matched against yesterday's index is unsafe after a timetable swap.
    if (f.cfg.adapter) return false;
    const body = await decompress(await readFile(file), { maxOutputLength: maxBytes });
    const { problem, timestamp } = feedMessageProblem(body);
    if (problem) return false;
    const feedTime = timestamp === undefined ? undefined : timestamp * 1000;
    const until = Math.min(confirmedAt, feedTime ?? confirmedAt) + restoredMaxAgeS * 1000;
    if (now() > until) return false;
    f.bytes = body.byteLength;
    f.confirmedAt = confirmedAt;
    f.restoredUntil = until;
    if (feedTime !== undefined) f.feedTime = feedTime;
    return true;
  }

  start(): void {
    if (this.timer) return;
    this.abort = new AbortController();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.abort.abort();
    await Promise.all(this.running);
  }

  /** Starts what is due; a slow download from one host doesn't hold up another host. */
  private tick(): void {
    void this.pollDue();
  }

  /**
   * Starts the next due feed of every host that may be asked now (not one that is busy) and
   * resolves when those are done.
   */
  async pollDue(): Promise<void> {
    const now = this.opts.now();
    const jobs: Promise<void>[] = [];
    // (the hosts that have waited longest first: maxParallel mustn't starve the last ones)
    const due = [...this.hosts.values()]
      .filter((h) => !h.busy && h.nextAt <= now)
      .sort((a, b) => a.nextAt - b.nextAt);
    for (const h of due) {
      if (this.running.size >= this.opts.maxParallel) break;
      const next = this.nextFeed(h, now);
      if (!next) continue;
      h.busy = true;
      const job = this.update(next, h).finally(() => {
        h.busy = false;
        this.running.delete(job);
        // a gap shorter than the tick: don't wait for the next one
        const wait = h.nextAt - this.opts.now();
        if (this.timer && wait < this.opts.tickMs)
          setTimeout(() => this.timer && this.tick(), Math.max(0, wait)).unref?.();
      });
      this.running.add(job);
      jobs.push(job);
    }
    await Promise.all(jobs);
  }

  private nextFeed(h: HostState, now: number): FeedState | undefined {
    let best: FeedState | undefined;
    for (const f of h.feeds) {
      if (f.nextAt > now) continue;
      // a feed asked less than minIntervalS ago isn't due, whatever the answer was
      if (f.attemptedAt !== undefined && now - f.attemptedAt < this.opts.minIntervalS * 1000)
        continue;
      if (!best || (f.attemptedAt ?? -Infinity) < (best.attemptedAt ?? -Infinity)) best = f;
    }
    return best;
  }

  private async update(f: FeedState, h: HostState): Promise<void> {
    const { hostGapS, maxBackoffS, minIntervalS } = this.opts;
    const started = this.opts.now();
    f.attemptedAt = started;
    const group = [f, ...f.others];
    try {
      try {
        const r = await this.download(f);
        for (const target of group) await this.save(target, r.body);
        if (r.etag) f.etag = r.etag;
        else delete f.etag;
        if (r.lastModified) f.lastModified = r.lastModified;
        else delete f.lastModified;
      } catch (e) {
        if (!(e instanceof NotModified)) throw e;
      }
      const confirmed = new Date(this.opts.now());
      // for restore() (a new file has this time already, by the system's clock)
      for (const target of group) {
        await utimes(this.fileOf(target), confirmed, confirmed).catch((e) => {
          delete f.bytes; // the file is gone: ask for all of it again, not only for changes
          throw e;
        });
        target.confirmedAt = confirmed.getTime();
        delete target.restoredUntil;
        target.ok++;
        delete target.error;
      }
      f.failures = 0;
      h.failures = 0;
      h.nextAt = (h.ownGap ? this.opts.now() : started) + h.gapS * 1000;
    } catch (e) {
      if (this.abort.signal.aborted) return;
      for (const target of group) {
        target.failed++;
        target.error = describeError(e);
      }
      if (!(e instanceof NoRoom)) h.failures++;
      const now = this.opts.now();
      const longer = (s: number, n: number) => Math.min(maxBackoffS, s * 2 ** n);
      const refused = e instanceof TooMany || h.failures >= Math.max(3, h.feeds.length / 2);
      // (never less than the gap itself, even when that is above maxBackoffS)
      const waitS = refused
        ? Math.max(h.gapS, longer(Math.max(h.gapS, hostGapS), h.failures))
        : h.gapS;
      h.nextAt = now + waitS * 1000;
      if (!refused) f.nextAt = now + longer(minIntervalS, f.failures++) * 1000;
    }
    this.logChange(f);
  }

  private async save(f: FeedState, raw: Uint8Array) {
    const now = this.opts.now();
    let cfg = f.cfg;
    if (cfg.adapter === "foli" || cfg.adapter === "foli-alerts") {
      // Both feeds share this host queue. Cache the directory for its published half hour.
      if (!this.routes || this.routes.until <= now) {
        const { body } = await this.download({
          cfg: { ...cfg, url: "https://data.foli.fi/gtfs/v0/routes" },
        });
        this.routes = { map: foliRoutes(body), until: now + 1800000 };
      }
      cfg = { ...cfg, foliRoutes: this.routes.map };
    }
    const { body, timestamp, expires } =
      cfg.adapter && this.opts.prepare
        ? await this.opts.prepare(cfg, raw, this.opts.now())
        : prepareRt(cfg, raw, now);
    const file = this.fileOf(f);
    const level = { [constants.ZSTD_c_compressionLevel]: 1 };
    await writeFile(`${file}.tmp`, await compress(body, { params: level }));
    await rename(`${file}.tmp`, file);
    f.bytes = body.byteLength;
    if (expires !== undefined) f.expires = expires;
    if (timestamp !== undefined) f.feedTime = timestamp * 1000;
    else delete f.feedTime;
    f.changedAt = this.opts.now();
  }

  /** Logs when a feed starts failing (or fails differently) and when it works again. */
  private logChange(f: FeedState): void {
    const now = f.error ?? "";
    if (now === f.logged) return;
    // a single 429 now and then is normal (the relay waits longer then): only log a feed
    // that is going to be dropped, and recovering after that
    const served = this.answer(f).status === 200;
    if (now && served) return;
    this.opts.log?.(
      now ? `GTFS-RT ${f.cfg.id}: ${now} (not served)` : `GTFS-RT ${f.cfg.id}: works again`,
    );
    f.logged = now;
  }

  private async download(
    f: Pick<FeedState, "cfg" | "bytes" | "etag" | "lastModified">,
  ): Promise<{ body: Uint8Array; etag?: string; lastModified?: string }> {
    const headers: Record<string, string> = {
      "User-Agent": this.opts.userAgent,
      // anything else as a last resort: Brittany's server names its files
      // application/protocolbuffer and answers 406 without it. The body is checked.
      Accept: "application/x-protobuf, application/octet-stream, */*;q=0.1",
    };
    if (f.cfg.adapter === "pid" || f.cfg.adapter === "avl")
      headers.Accept = "application/xml, application/rss+xml, text/xml";
    const json = f.cfg.adapter === "foli" || f.cfg.adapter === "foli-alerts";
    if (json) headers.Accept = "application/json";
    if (new URL(f.cfg.url).origin === "https://api.entur.io")
      headers["ET-Client-Name"] = this.opts.enturClient;
    // only with a copy to fall back on
    const copy = f.bytes !== undefined;
    if (copy && f.etag) headers["If-None-Match"] = f.etag;
    else if (copy && f.lastModified) headers["If-Modified-Since"] = f.lastModified;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.opts.timeoutMs)]);
    // our own configured URLs: redirects are followed (fetch's default limit)
    const res = await this.opts.fetch(f.cfg.url, {
      headers,
      signal,
      ...(headers["ET-Client-Name"] || (f.cfg.adapter && f.cfg.url.startsWith("http:"))
        ? { redirect: "error" as const }
        : {}),
    });
    if (res.status === 304 && copy) {
      await res.body?.cancel();
      throw new NotModified();
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new (res.status === 429 ? TooMany : Error)(`HTTP ${res.status}`);
    }
    const max = json
      ? Math.min(this.opts.maxBytes, 8 * 1024 * 1024)
      : f.cfg.adapter === "pid" || f.cfg.adapter === "avl"
        ? Math.min(this.opts.maxBytes, 2 * 1024 * 1024)
        : this.opts.maxBytes;
    if (Number(res.headers.get("content-length") ?? 0) > max) {
      await res.body?.cancel();
      throw new Error(`response larger than ${max} bytes`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          this.loading += value.byteLength;
          if (total > max || this.loading > this.opts.maxLoadingBytes) {
            await reader.cancel();
            if (total > max) throw new Error(`response larger than ${max} bytes`);
            throw new NoRoom(
              `the downloads under way larger than ${this.opts.maxLoadingBytes} bytes together`,
            );
          }
          chunks.push(value);
        }
      }
    } finally {
      this.loading -= total;
    }
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    return {
      body: Buffer.concat(chunks, total),
      ...(etag && { etag }),
      ...(lastModified && { lastModified }),
    };
  }

  private fileOf(f: FeedState): string {
    return join(this.opts.dir, f.name);
  }

  private answer(f: FeedState): RtAnswer {
    const now = this.opts.now();
    if (
      f.bytes === undefined ||
      f.confirmedAt === undefined ||
      (f.expires !== undefined && now > f.expires) ||
      now - f.confirmedAt > this.opts.maxAgeS * 1000 ||
      (f.restoredUntil !== undefined && now > f.restoredUntil)
    )
      return { status: 503 };
    return {
      status: 200,
      file: this.fileOf(f),
      ...(f.changedAt !== undefined && { lastModified: new Date(f.changedAt).toUTCString() }),
    };
  }

  /** What MOTIS gets for feed `id`. */
  get(id: string): RtAnswer {
    const f = this.feeds.get(id);
    return f ? this.answer(f) : { status: 404 };
  }

  /** Per feed, for /health. */
  status() {
    const now = this.opts.now();
    const age = (t: number | undefined) =>
      t === undefined ? null : Math.max(0, Math.round((now - t) / 1000));
    return [...this.feeds.values()].map((f) => ({
      id: f.cfg.id,
      host: f.host,
      served: this.answer(f).status === 200,
      bytes: f.bytes ?? 0,
      confirmedAgeS: age(f.confirmedAt),
      changedAgeS: age(f.changedAt),
      feedAgeS: age(f.feedTime),
      ok: f.ok,
      failed: f.failed,
      ...(f.error && { error: f.error }),
    }));
  }
}
