// Relays the realtime feeds (GTFS-RT) to MOTIS (docs/data-sources/transit.md#realtime).
//
// MOTIS fetches every realtime URL each update_interval (60 s), all at the same moment and
// without conditional requests. OpenOV answers that with "429 Too Many Requests" for some of
// them (an HTML page), which MOTIS reads as a broken feed: that feed's delays are gone until
// the next minute's fetch works. MOTIS fetches the feeds from here instead:
//
// - The feeds of one host are fetched one after another, at least hostGapS apart, longer
//   after an error (doubling up to maxBackoffS); each feed at most every minIntervalS. Of the
//   feeds that are due, the one asked least recently goes first, so a failing feed can't
//   starve the others.
// - Conditional requests (If-None-Match / If-Modified-Since); a 304 confirms the copy.
// - A response replaces the copy only when it is a GTFS-RT FeedMessage (feedMessageProblem).
// - MOTIS gets the last good copy, or 503 when the publisher hasn't confirmed it for
//   maxAgeS (no delays then, rather than old ones). A feed that is slow to change (the DE
//   alerts mirror rewrites its file every ~10 min) stays served as long as it is confirmed.

import { readFile } from "node:fs/promises";
import { validateFeedList } from "./gbfs/poller.ts";

export interface RtFeed {
  id: string;
  url: string;
}

export interface RtRelayOptions {
  feeds: RtFeed[];
  userAgent: string;
  fetch?: typeof fetch;
  /** ms since epoch; default Date.now */
  now?: () => number;
  /** A feed is fetched at most this often. */
  minIntervalS?: number;
  /** Between two requests to the same host. */
  hostGapS?: number;
  /** Longest pause for a host after errors in a row. */
  maxBackoffS?: number;
  /** A copy the publisher hasn't confirmed (200 or 304) for this long isn't served. */
  maxAgeS?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** How often start() checks for due feeds. */
  tickMs?: number;
  log?: (msg: string) => void;
}

interface FeedState {
  cfg: RtFeed;
  host: string;
  body?: Uint8Array;
  etag?: string;
  lastModified?: string;
  /** Last 200 or 304 from the publisher. */
  confirmedAt?: number;
  /** Last 200 with a new copy. */
  changedAt?: number;
  /** The copy's header timestamp (ms). */
  feedTime?: number;
  attemptedAt?: number;
  error?: string;
  ok: number;
  failed: number;
  /** The error text last logged ("" = none). */
  logged: string;
}

interface HostState {
  nextAt: number;
  failures: number;
  busy: boolean;
}

export type RtAnswer =
  | { status: 200; body: Uint8Array; lastModified?: string }
  | { status: 404 | 503 };

/** Reads and validates the feed list: [{"id": "...", "url": "https://..."}]. */
export async function loadRtFeedList(path: string): Promise<RtFeed[]> {
  return validateFeedList(JSON.parse(await readFile(path, "utf8")));
}

/** Reads a protobuf varint at `pos`; undefined when it runs past the end or is too long. */
function varint(buf: Uint8Array, pos: number): [number, number] | undefined {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < 10; i++) {
    const b = buf[pos + i];
    if (b === undefined) return undefined;
    value += (b & 0x7f) * scale;
    scale *= 128;
    if (b < 0x80) return [value, pos + i + 1];
  }
  return undefined;
}

/**
 * Walks the fields of one protobuf message: calls `field(number, wireType, start, end)` for
 * each (start..end is a length-delimited field's content, or the varint's value as `start`).
 * False when the bytes aren't a well-formed message (an HTML page isn't).
 */
function fields(
  buf: Uint8Array,
  from: number,
  to: number,
  field: (num: number, wire: number, start: number, end: number) => void,
): boolean {
  let pos = from;
  while (pos < to) {
    const key = varint(buf, pos);
    if (!key) return false;
    pos = key[1];
    const num = Math.floor(key[0] / 8);
    const wire = key[0] % 8;
    if (num === 0) return false;
    if (wire === 0) {
      const v = varint(buf, pos);
      if (!v || v[1] > to) return false;
      field(num, wire, v[0], v[1]);
      pos = v[1];
    } else if (wire === 1 || wire === 5) {
      const end = pos + (wire === 1 ? 8 : 4);
      if (end > to) return false;
      field(num, wire, pos, end);
      pos = end;
    } else if (wire === 2) {
      const len = varint(buf, pos);
      if (!len || len[1] + len[0] > to) return false;
      field(num, wire, len[1], len[1] + len[0]);
      pos = len[1] + len[0];
    } else return false; // groups (3, 4) aren't used in GTFS-RT; 6, 7 don't exist
  }
  return pos === to;
}

/** FeedEntity's message fields: trip_update, vehicle, alert, shape, stop, trip_modifications. */
const ENTITY_MESSAGES = new Set([3, 4, 5, 6, 7, 8]);
/** Alert's TranslatedString fields (url, header, description, tts …, cause/effect detail). */
const ALERT_TEXTS = new Set([8, 10, 11, 12, 13, 16, 17]);

/** The numbers of the fields (with wire type `wire`) a message has, or null if it is broken. */
function fieldNumbers(buf: Uint8Array, start: number, end: number): Map<number, number[]> | null {
  const seen = new Map<number, number[]>();
  const ok = fields(buf, start, end, (num, wire) => {
    seen.set(num, [...(seen.get(num) ?? []), wire]);
  });
  return ok ? seen : null;
}

/** All occurrences of message field `num` in buf[start, end). */
function messages(buf: Uint8Array, start: number, end: number, num: number) {
  const out: Array<[number, number]> = [];
  fields(buf, start, end, (n, wire, a, b) => {
    if (n === num && wire === 2) out.push([a, b]);
  });
  return out;
}

/**
 * What a FeedEntity part lacks of the fields gtfs-realtime.proto marks `required` (proto2):
 * a parser such as MOTIS' rejects the whole feed over one of them, so such a copy mustn't
 * replace a good one. TripUpdate.trip; VehiclePosition.position's latitude and longitude;
 * each translation's text in an alert.
 */
function missingRequired(
  buf: Uint8Array,
  num: number,
  start: number,
  end: number,
): string | undefined {
  const has = (f: Map<number, number[]> | null, n: number, wire: number) =>
    f?.get(n)?.includes(wire);
  if (num === 3 && !has(fieldNumbers(buf, start, end), 1, 2)) return "trip update without trip";
  if (num === 4)
    for (const [a, b] of messages(buf, start, end, 2)) {
      const position = fieldNumbers(buf, a, b);
      if (!has(position, 1, 5) || !has(position, 2, 5)) return "vehicle position without lat/lon";
    }
  if (num === 5)
    for (const text of ALERT_TEXTS)
      for (const [a, b] of messages(buf, start, end, text))
        for (const [c, d] of messages(buf, a, b, 1))
          if (!has(fieldNumbers(buf, c, d), 1, 2)) return "alert translation without text";
  return undefined;
}

/**
 * Why `buf` is no GTFS-RT FeedMessage (undefined: it is one), and its header timestamp (s).
 * Checks the message's own fields, the header (field 1, with gtfs_realtime_version) and each
 * entity (field 2: an id; its trip update, vehicle, alert … well-formed messages with the
 * fields the schema requires, see missingRequired). The framing deeper than that (inside stop
 * time updates, translations …) is left to MOTIS: a copy broken there gets through, as it
 * did when MOTIS fetched the feeds itself.
 */
export function feedMessageProblem(buf: Uint8Array): { problem?: string; timestamp?: number } {
  let header: [number, number] | undefined;
  let headers = 0;
  const entities: Array<[number, number]> = [];
  if (
    !fields(buf, 0, buf.length, (num, wire, start, end) => {
      if (num === 1 && wire === 2) {
        header = [start, end];
        headers++;
      }
      if (num === 2 && wire === 2) entities.push([start, end]);
    })
  )
    return { problem: "not a protobuf message" };
  if (!header || headers !== 1) return { problem: "no feed header" };
  let version = false;
  let timestamp: number | undefined;
  if (
    !fields(buf, header[0], header[1], (num, wire, start) => {
      if (num === 1 && wire === 2) version = true;
      if (num === 3 && wire === 0) timestamp = start;
    })
  )
    return { problem: "broken feed header" };
  if (!version) return { problem: "no gtfs_realtime_version in the header" };
  for (const [from, to] of entities) {
    let id = false;
    const parts: Array<[number, number, number]> = [];
    const wellFormed = fields(buf, from, to, (num, wire, start, end) => {
      if (num === 1 && wire === 2) id = true;
      if (ENTITY_MESSAGES.has(num) && wire === 2) parts.push([num, start, end]);
    });
    if (!wellFormed || parts.some(([, a, b]) => !fields(buf, a, b, () => {})))
      return { problem: "broken entity" };
    if (!id) return { problem: "entity without id" };
    for (const [num, a, b] of parts) {
      const missing = missingRequired(buf, num, a, b);
      if (missing) return { problem: missing };
    }
  }
  return timestamp === undefined ? {} : { timestamp };
}

class NotModified {}

export class RtRelay {
  private readonly opts: Required<Omit<RtRelayOptions, "log">> & Pick<RtRelayOptions, "log">;
  private readonly feeds = new Map<string, FeedState>();
  private readonly hosts = new Map<string, HostState>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  /** Requests under way (one per host at most), for stop(). */
  private readonly running = new Set<Promise<void>>();

  constructor(opts: RtRelayOptions) {
    this.opts = {
      fetch: globalThis.fetch,
      now: Date.now,
      minIntervalS: 60,
      hostGapS: 30,
      maxBackoffS: 300,
      maxAgeS: 600,
      timeoutMs: 30_000,
      maxBytes: 64 * 1024 * 1024, // OpenOV's largest feed is ~6.5 MB
      tickMs: 1000,
      ...opts,
    };
    for (const cfg of opts.feeds) {
      const host = new URL(cfg.url).host;
      this.feeds.set(cfg.id, { cfg, host, ok: 0, failed: 0, logged: "" });
      if (!this.hosts.has(host)) this.hosts.set(host, { nextAt: 0, failures: 0, busy: false });
    }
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
    for (const [host, h] of this.hosts) {
      if (h.busy || h.nextAt > now) continue;
      const next = this.nextFeed(host, now);
      if (!next) continue;
      h.busy = true;
      const job = this.update(next, h).finally(() => {
        h.busy = false;
        this.running.delete(job);
      });
      this.running.add(job);
      jobs.push(job);
    }
    await Promise.all(jobs);
  }

  private nextFeed(host: string, now: number): FeedState | undefined {
    let best: FeedState | undefined;
    for (const f of this.feeds.values()) {
      if (f.host !== host) continue;
      // a feed confirmed less than minIntervalS ago isn't due (one that failed since is)
      if (f.confirmedAt !== undefined && now - f.confirmedAt < this.opts.minIntervalS * 1000)
        continue;
      if (!best || (f.attemptedAt ?? -Infinity) < (best.attemptedAt ?? -Infinity)) best = f;
    }
    return best;
  }

  private async update(f: FeedState, h: HostState): Promise<void> {
    const { hostGapS, maxBackoffS } = this.opts;
    f.attemptedAt = this.opts.now();
    try {
      try {
        const r = await this.download(f);
        const { problem, timestamp } = feedMessageProblem(r.body);
        if (problem) throw new Error(problem);
        f.body = r.body;
        if (r.etag) f.etag = r.etag;
        else delete f.etag;
        if (r.lastModified) f.lastModified = r.lastModified;
        else delete f.lastModified;
        if (timestamp !== undefined) f.feedTime = timestamp * 1000;
        else delete f.feedTime;
        f.changedAt = this.opts.now();
      } catch (e) {
        if (!(e instanceof NotModified)) throw e;
      }
      f.confirmedAt = this.opts.now();
      f.ok++;
      delete f.error;
      h.failures = 0;
      h.nextAt = this.opts.now() + hostGapS * 1000;
    } catch (e) {
      if (this.abort.signal.aborted) return;
      f.failed++;
      f.error = e instanceof Error ? e.message : String(e);
      h.failures++;
      h.nextAt = this.opts.now() + Math.min(maxBackoffS, hostGapS * 2 ** h.failures) * 1000;
    }
    this.logChange(f);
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
    f: FeedState,
  ): Promise<{ body: Uint8Array; etag?: string; lastModified?: string }> {
    const headers: Record<string, string> = {
      "User-Agent": this.opts.userAgent,
      Accept: "application/x-protobuf, application/octet-stream",
    };
    // only with a copy to fall back on
    if (f.body && f.etag) headers["If-None-Match"] = f.etag;
    else if (f.body && f.lastModified) headers["If-Modified-Since"] = f.lastModified;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.opts.timeoutMs)]);
    // our own configured URLs: redirects are followed (fetch's default limit)
    const res = await this.opts.fetch(f.cfg.url, { headers, signal });
    if (res.status === 304 && f.body) {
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
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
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
    }
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    return {
      body: Buffer.concat(chunks, total),
      ...(etag && { etag }),
      ...(lastModified && { lastModified }),
    };
  }

  private answer(f: FeedState): RtAnswer {
    const now = this.opts.now();
    if (!f.body || f.confirmedAt === undefined || now - f.confirmedAt > this.opts.maxAgeS * 1000)
      return { status: 503 };
    return {
      status: 200,
      body: f.body,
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
      bytes: f.body?.byteLength ?? 0,
      confirmedAgeS: age(f.confirmedAt),
      changedAgeS: age(f.changedAt),
      feedAgeS: age(f.feedTime),
      ok: f.ok,
      failed: f.failed,
      ...(f.error && { error: f.error }),
    }));
  }
}
