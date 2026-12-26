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
// - What would move a trip to a wrong day or by hours is left out of the copy (plausible).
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

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

export interface RtFeed {
  id: string;
  url: string;
}

export interface RtRelayOptions {
  feeds: RtFeed[];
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
  return validateFeedList(JSON.parse(await readFile(path, "utf8")));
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

/** Where the varint read by readVarint ends (scratch: no allocation per field). */
let after = 0;

/**
 * Reads a protobuf varint at `pos`, before `to`, of at most `maxBytes` bytes (5: a tag or a
 * length, which must fit 32 bits; 10: a value, whose 10th byte is 0 or 1). Its value (inexact
 * above 2^53, only checked), or -1 when it runs past `to` or breaks those limits; sets `after`.
 */
function readVarint(buf: Uint8Array, pos: number, to: number, maxBytes: 5 | 10): number {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < maxBytes; i++) {
    if (pos + i >= to) return -1;
    const b = buf[pos + i] as number;
    value += (b & 0x7f) * scale;
    scale *= 128;
    if (b < 0x80) {
      if (maxBytes === 5 ? value > 0xffffffff : i === 9 && b > 1) return -1;
      after = pos + i + 1;
      return value;
    }
  }
  return -1;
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
    const key = readVarint(buf, pos, to, 5);
    if (key < 8) return false; // field number 0, or broken
    pos = after;
    const num = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const v = readVarint(buf, pos, to, 10);
      if (v < 0) return false;
      pos = after; // (field() may read more, which moves `after`)
      field(num, wire, v, pos);
    } else if (wire === 1 || wire === 5) {
      const end = pos + (wire === 1 ? 8 : 4);
      if (end > to) return false;
      field(num, wire, pos, end);
      pos = end;
    } else if (wire === 2) {
      const len = readVarint(buf, pos, to, 5);
      if (len < 0 || len > 0x7fffffff || after + len > to) return false;
      const start = after;
      pos = start + len;
      field(num, wire, start, pos);
    } else return false; // groups (3, 4) aren't used in GTFS-RT; 6, 7 don't exist
  }
  return pos === to;
}

/**
 * The GTFS-RT schema as far as checking a feed needs it (gtfs-realtime.proto, google/transit):
 * per message, which fields are messages (and of which type) and which fields are
 * `required` (proto2: number, wire type, what to say if missing). A parser such as MOTIS'
 * rejects the whole feed over a broken nested message or a missing required field, so such
 * a copy mustn't replace a good one. Strings and numbers aren't looked into.
 */
interface MessageSchema {
  children?: Record<number, string>;
  required?: Array<[number, number, string]>;
}
const TEXT = "TranslatedString";
const SCHEMA: Record<string, MessageSchema> = {
  FeedMessage: {
    children: { 1: "FeedHeader", 2: "FeedEntity" },
    required: [[1, 2, "no feed header"]],
  },
  FeedHeader: { required: [[1, 2, "no gtfs_realtime_version in the header"]] },
  FeedEntity: {
    children: {
      3: "TripUpdate",
      4: "VehiclePosition",
      5: "Alert",
      6: "Shape",
      7: "Stop",
      8: "TripModifications",
    },
    required: [[1, 2, "entity without id"]],
  },
  TripUpdate: {
    children: {
      1: "TripDescriptor",
      2: "StopTimeUpdate",
      3: "VehicleDescriptor",
      6: "TripProperties",
    },
    required: [[1, 2, "trip update without trip"]],
  },
  StopTimeUpdate: { children: { 2: "StopTimeEvent", 3: "StopTimeEvent", 6: "StopTimeProperties" } },
  StopTimeEvent: {},
  StopTimeProperties: {},
  TripProperties: {},
  TripDescriptor: { children: { 7: "ModifiedTripSelector" } },
  ModifiedTripSelector: {},
  VehicleDescriptor: {},
  VehiclePosition: {
    children: { 1: "TripDescriptor", 2: "Position", 8: "VehicleDescriptor", 11: "CarriageDetails" },
  },
  CarriageDetails: {},
  Position: {
    required: [
      [1, 5, "position without latitude"],
      [2, 5, "position without longitude"],
    ],
  },
  Alert: {
    children: {
      1: "TimeRange",
      2: "TimeRange",
      3: "TimeRange",
      5: "EntitySelector",
      8: TEXT,
      10: TEXT,
      11: TEXT,
      12: TEXT,
      13: TEXT,
      15: "TranslatedImage",
      16: TEXT,
      17: TEXT,
      18: TEXT,
    },
  },
  TimeRange: {},
  EntitySelector: { children: { 4: "TripDescriptor" } },
  TranslatedString: { children: { 1: "Translation" } },
  Translation: { required: [[1, 2, "translation without text"]] },
  TranslatedImage: { children: { 1: "LocalizedImage" } },
  LocalizedImage: {
    required: [
      [1, 2, "image without url"],
      [2, 2, "image without media type"],
    ],
  },
  Shape: {},
  Stop: { children: { 2: TEXT, 3: TEXT, 4: TEXT, 5: TEXT, 9: TEXT, 15: TEXT } },
  TripModifications: { children: { 1: "SelectedTrips", 4: "Modification" } },
  SelectedTrips: {},
  Modification: { children: { 1: "StopSelector", 2: "StopSelector", 4: "ReplacementStop" } },
  StopSelector: {},
  ReplacementStop: {},
};

/**
 * What is wrong with a message of `type` in buf[from, to) and the messages in it: `broken`
 * when the bytes aren't well-formed (at any depth: the parent's label goes down), the
 * missing required field, or undefined. One pass, depth-first: nothing is collected, so the
 * memory used doesn't grow with the number of entities. (fields() without callbacks: a 5 MB
 * feed has ~10⁶ messages.)
 */
function messageProblem(
  buf: Uint8Array,
  type: string,
  from: number,
  to: number,
  broken: string,
): string | undefined {
  const schema = SCHEMA[type];
  const children = schema?.children;
  const required = schema?.required;
  let found = 0; // bit i: required[i] seen
  let pos = from;
  while (pos < to) {
    const key = readVarint(buf, pos, to, 5);
    if (key < 8) return broken; // field number 0, or broken
    pos = after;
    const num = Math.floor(key / 8);
    const wire = key % 8;
    if (required)
      for (let r = 0; r < required.length; r++) {
        const [n, w] = required[r] as [number, number, string];
        if (n === num && w === wire) found |= 1 << r;
      }
    if (wire === 0) {
      if (readVarint(buf, pos, to, 10) < 0) return broken;
      pos = after;
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4;
      if (pos > to) return broken;
    } else if (wire === 2) {
      const len = readVarint(buf, pos, to, 5);
      if (len < 0 || len > 0x7fffffff || after + len > to) return broken;
      pos = after;
      const child = children?.[num];
      if (child) {
        const label =
          type === "FeedMessage" ? (num === 1 ? "broken feed header" : "broken entity") : broken;
        const problem = messageProblem(buf, child, pos, pos + len, label);
        if (problem) return problem;
      }
      pos += len;
    } else return broken;
  }
  if (pos !== to) return broken;
  if (required)
    for (let r = 0; r < required.length; r++)
      if (!(found & (1 << r))) return (required[r] as [number, number, string])[2];
  return undefined;
}

/**
 * Why `buf` is no GTFS-RT FeedMessage (undefined: it is one), and its header timestamp (s).
 * Checks the framing of every message the schema knows, nested ones too, and the fields it
 * marks required (SCHEMA).
 */
export function feedMessageProblem(buf: Uint8Array): { problem?: string; timestamp?: number } {
  const problem = messageProblem(buf, "FeedMessage", 0, buf.length, "not a protobuf message");
  if (problem) return { problem };
  // exactly one header (protobuf would merge several), and its timestamp
  let headers = 0;
  let header: [number, number] = [0, 0];
  fields(buf, 0, buf.length, (num, wire, start, end) => {
    if (num === 1 && wire === 2) {
      headers++;
      header = [start, end];
    }
  });
  if (headers !== 1) return { problem: "no feed header" };
  let timestamp: number | undefined;
  fields(buf, header[0], header[1], (num, wire, start) => {
    if (num === 3 && wire === 0) timestamp = start;
  });
  return timestamp === undefined ? {} : { timestamp };
}

/**
 * A trip without a date is one of MOTIS' "today", the UTC date of the feed's timestamp. A bus at 1:30 belongs to
 * yesterday's timetable ("25:30"), so from midnight UTC on tonight's delay moves the next night's bus, by a day if
 * the feed has times. By 5:00 in Central Europe nearly all trips on the road are today's.
 */
function isNight(at: number): boolean {
  return new Date(at).getUTCHours() < 5 && Number(BERLIN_HOUR.format(at)) < 5;
}
const BERLIN_HOUR = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin",
  hour: "2-digit",
});
/** No bus leaves that early: the vehicle has a later trip already, or the feed is wrong (transit.md#delays-on-the-wrong-day). */
const TOO_EARLY_S = -3600;
/** Later than this it's another day's trip. Trains can be hours late. */
const TOO_LATE_S = 12 * 3600;
// GTFS-RT's TripDescriptor.ScheduleRelationship
const CANCELED = 3;
const ADDED = [1, 8]; // and NEW

/** The int32 whose varint ends at `end`. (A negative one has 10 bytes: too large for readVarint to be exact.) */
function int32(buf: Uint8Array, end: number): number {
  let from = end - 1;
  while ((buf[from - 1] ?? 0) >= 0x80) from--;
  let value = 0;
  for (let i = 0; i < 5 && from + i < end; i++) value |= ((buf[from + i] ?? 0) & 0x7f) << (7 * i);
  return value;
}

/** Whether MOTIS may have the trip_update or vehicle in buf[from, to). */
function plausibleTrip(buf: Uint8Array, from: number, to: number, night: boolean): boolean {
  let dated = false;
  let relationship = 0;
  let good = true;
  fields(buf, from, to, (num, wire, start, end) => {
    if (wire !== 2) return;
    if (num === 1)
      fields(buf, start, end, (n, w, a, b) => {
        if (n === 3 && w === 2 && b > a) dated = true;
        if (n === 4 && w === 0) relationship = a;
      });
    // (a vehicle's field 2 is its position, all floats)
    if (num === 2)
      fields(buf, start, end, (n, w, a, b) => {
        if ((n !== 2 && n !== 3) || w !== 2) return; // arrival, departure
        fields(buf, a, b, (k, kind, _value, until) => {
          if (k !== 1 || kind !== 0) return;
          const delay = int32(buf, until);
          if (delay < TOO_EARLY_S || delay > TOO_LATE_S) good = false;
        });
      });
  });
  // Undated cancellations are mostly Renfe's long-distance trains: by day, so today is right. An added trip needs
  // no date, and without its live data there is no such bus at all.
  if (relationship === CANCELED) return true;
  return good && (dated || !night || ADDED.includes(relationship));
}

/**
 * The (checked) feed without the trips whose delay can't be right, or would land on another day's trip: rather
 * no delay than a bus that is missing in the search. `at`: the feed's timestamp, ms.
 */
export function plausible(buf: Uint8Array, at: number): Uint8Array {
  const night = isNight(at);
  const kept: Uint8Array[] = [];
  let from = 0; // of what is kept
  let pos = 0; // of the field
  fields(buf, 0, buf.length, (num, wire, start, end) => {
    if (num === 2 && wire === 2) {
      let good = true;
      fields(buf, start, end, (n, w, a, b) => {
        if ((n === 3 || n === 4) && w === 2 && !plausibleTrip(buf, a, b, night)) good = false;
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

class NotModified {}
/** The host refuses us, not this feed only. */
class TooMany extends Error {}
/** The response doesn't fit in maxLoadingBytes: not the host's fault. */
class NoRoom extends Error {}

export class RtRelay {
  private readonly opts: Required<Omit<RtRelayOptions, "log" | "hostGaps">> &
    Pick<RtRelayOptions, "log" | "hostGaps">;
  private readonly feeds = new Map<string, FeedState>();
  private readonly hosts = new Map<string, HostState>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private abort = new AbortController();
  /** Requests under way (one per host at most), for stop(). */
  private readonly running = new Set<Promise<void>>();
  /** Bytes of the responses being read. */
  private loading = 0;

  constructor(opts: RtRelayOptions) {
    this.opts = {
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
    for (const cfg of opts.feeds) {
      const host = new URL(cfg.url).host;
      // (validateFeedList allows only ids that are file names; the URL's hash: a feed list from
      // a new import may give the id to another feed)
      const url = createHash("sha256").update(cfg.url).digest("hex").slice(0, 12);
      const name = `${cfg.id}.${url}.pb.zst`;
      const feed = { cfg, host, name, nextAt: 0, failures: 0, ok: 0, failed: 0, logged: "" };
      this.feeds.set(cfg.id, feed);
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
    const file = this.fileOf(f);
    try {
      try {
        const r = await this.download(f);
        const { problem, timestamp } = feedMessageProblem(r.body);
        if (problem) throw new Error(problem);
        const level = { [constants.ZSTD_c_compressionLevel]: 1 };
        const at = timestamp === undefined ? this.opts.now() : timestamp * 1000;
        const body = plausible(r.body, at);
        await writeFile(`${file}.tmp`, await compress(body, { params: level }));
        await rename(`${file}.tmp`, file);
        f.bytes = body.byteLength;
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
      const confirmed = new Date(this.opts.now());
      // for restore() (a new file has this time already, by the system's clock)
      await utimes(file, confirmed, confirmed).catch((e) => {
        delete f.bytes; // the file is gone: ask for all of it again, not only for changes
        throw e;
      });
      f.confirmedAt = confirmed.getTime();
      delete f.restoredUntil;
      f.ok++;
      delete f.error;
      f.failures = 0;
      h.failures = 0;
      h.nextAt = (h.ownGap ? this.opts.now() : started) + h.gapS * 1000;
    } catch (e) {
      if (this.abort.signal.aborted) return;
      f.failed++;
      f.error = describeError(e);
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
    const copy = f.bytes !== undefined;
    if (copy && f.etag) headers["If-None-Match"] = f.etag;
    else if (copy && f.lastModified) headers["If-Modified-Since"] = f.lastModified;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.opts.timeoutMs)]);
    // our own configured URLs: redirects are followed (fetch's default limit)
    const res = await this.opts.fetch(f.cfg.url, { headers, signal });
    if (res.status === 304 && copy) {
      await res.body?.cancel();
      throw new NotModified();
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new (res.status === 429 ? TooMany : Error)(`HTTP ${res.status}`);
    }
    const max = this.opts.maxBytes;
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
