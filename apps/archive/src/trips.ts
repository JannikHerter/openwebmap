import { NONE, PER_STOP, readTripUpdates, type TripUpdate } from "./gtfs-rt.ts";
import type { Service } from "./service.ts";
import type { StreamWriter } from "./writer.ts";

/** A line of a `trips` file: a route's sequence of stops, numbered from 0 in each file. */
export interface PatternLine {
  p: number;
  route: string;
  /** "<sequence> <stop id>", see `TripUpdate.stops`. */
  stops: string[];
}

/** A line of a `trips` file: a trip as its feed last had it, after it ended. */
export interface TripLine {
  trip: string;
  date: string;
  start?: string;
  /** 3 cancelled … (left out: as scheduled) */
  rel?: number;
  /** The `PatternLine` with its stops. */
  pattern: number;
  /**
   * Unix time (s) of its last change, by the trip's own time in the feed or else the feed's: a stop
   * time after that is a forecast, one before it a fact, unless it is in `ahead`.
   */
  seen: number;
  /**
   * Arrival, departure, arrival, … of the stops in Unix seconds, each as the difference to the
   * known one before it; null: unknown. The timetable's times are these minus the delays.
   */
  t?: Array<number | null>;
  /** The delays in seconds, in the same way. */
  d?: Array<number | null>;
  /** Stops it didn't serve (index into the pattern's). */
  skip?: number[];
  /**
   * Times that were still ahead when their stop was last in the feed, so nobody confirmed them:
   * the index into `t`, and how many seconds ahead they were. 0 seconds: past, but the feed calls
   * the time uncertain.
   */
  ahead?: Array<[index: number, seconds: number]>;
  /** The service stopped while the trip was running: a later line may have the rest. */
  open?: 1;
}

interface Open {
  update: TripUpdate;
  /** The round it was last in the feed, and the last one that changed it (ms). */
  seenAt: number;
  changedAt: number;
  /** When the feed knew what it said in those two (Unix s): often long before the round. */
  saidAt: number;
  changeSaidAt: number;
  written: boolean;
}

/** A trip that has been missing from its feed for this long is over (feeds have gaps). */
const GONE_MS = 10 * 60_000;
/** … and one that is still in it, unchanged, this long after its last stop (cancelled ones stay for days). */
const DONE_MS = 60 * 60_000;
/**
 * Until this hour (UTC) a trip without a date can be one of yesterday's timetable ("25:30") or of
 * today's, and its feed doesn't say which.
 */
const NIGHT_ENDS = 4;
const CANCELLED = 3;
/** Finished trips are written together: a small frame compresses badly. */
const WRITE_EVERY_MS = 30 * 60_000;
const WRITE_AT = 5000;
/** So many finished trips wait for the next try when they can't be written (no room, a disk error). */
const KEEP = 20_000;

const keyOf = (t: TripUpdate) => `${t.date}|${t.trip}|${t.start}`;

/** A stop's sequence number; NaN: its feed has none (" <stop id>"). */
const sequenceOf = (stop: string) => (stop[0] === " " ? Number.NaN : Number.parseInt(stop, 10));

/** The last known time of a trip (Unix s), or 0. */
function lastTime(t: TripUpdate): number {
  let last = 0;
  for (let i = 0; i < t.times.length; i += 2) last = Math.max(last, t.times[i] as number);
  return last;
}

const uncertain = (t: TripUpdate) =>
  String(t.ahead?.flatMap(([i, seconds]) => (seconds === 0 ? [i] : [])) ?? "");

function same(a: TripUpdate, b: TripUpdate): boolean {
  return (
    a.rel === b.rel &&
    a.stops.length === b.stops.length &&
    a.skipped.length === b.skipped.length &&
    a.times.every((v, i) => v === b.times[i]) &&
    a.stops.every((s, i) => s === b.stops[i]) &&
    a.skipped.every((s, i) => s === b.skipped[i]) &&
    uncertain(a) === uncertain(b)
  );
}

/**
 * What is known of a trip after its feed's next version of it. Some feeds leave out the stops a
 * vehicle has passed: those keep what was last said about them. `seenAt` (Unix s): when the feed
 * had `old`.
 */
export function mergeTrip(old: TripUpdate, next: TripUpdate, seenAt: number): TripUpdate {
  const first = next.stops[0];
  if (first === undefined)
    return { ...old, rel: next.rel, ahead: aheadOf(old, old.stops.length, seenAt) };
  // where the new version starts in the old one; a loop has a stop twice: take the place that
  // leaves about as many stops as there are now
  let at = -1;
  let off = Number.POSITIVE_INFINITY;
  old.stops.forEach((s, i) => {
    const d = Math.abs(old.stops.length - i - next.stops.length);
    if (s === first && d < off) [at, off] = [i, d];
  });
  if (at < 0) {
    // not among them: with sequence numbers it still has a place
    const sequence = sequenceOf(first);
    at = Number.isNaN(sequence) ? 0 : old.stops.findIndex((s) => !(sequenceOf(s) < sequence));
    if (at < 0) at = old.stops.length;
  }
  if (at === 0) return next;
  const times = new Int32Array(at * PER_STOP + next.times.length);
  times.set(old.times.subarray(0, at * PER_STOP));
  times.set(next.times, at * PER_STOP);
  return {
    ...next,
    stops: [...old.stops.slice(0, at), ...next.stops],
    times,
    skipped: [...old.skipped.filter((i) => i < at), ...next.skipped.map((i) => i + at)],
    ahead: [
      ...aheadOf(old, at, seenAt),
      ...(next.ahead ?? []).map(([i, s]): [number, number] => [i + at * 2, s]),
    ],
  };
}

/** `TripLine.ahead` of the first `stops` stops, which the feed had for the last time at `seenAt`. */
function aheadOf(old: TripUpdate, stops: number, seenAt: number): NonNullable<TripUpdate["ahead"]> {
  const ahead = new Map((old.ahead ?? []).filter(([i]) => i < stops * 2));
  for (let i = 0; i < stops * 2; i++) {
    const seconds = (old.times[i * 2] as number) - seenAt;
    if (seconds > 0 && !ahead.get(i)) ahead.set(i, seconds);
  }
  return [...ahead];
}

/** Every second number from `from`, each as the difference to the known one before it. */
function differences(times: Int32Array, from: 0 | 1): Array<number | null> | undefined {
  const out: Array<number | null> = [];
  let last = 0;
  let known = false;
  for (let i = from; i < times.length; i += 2) {
    const v = times[i] as number;
    out.push(v === NONE ? null : v - last);
    if (v === NONE) continue;
    last = v;
    known = true;
  }
  return known ? out : undefined;
}

export class TripsRecorder {
  private readonly transit: Service;
  private readonly feed: string;
  private readonly writer: StreamWriter;
  private readonly open = new Map<string, Open>();
  private patterns = new Map<string, number>();
  private ended: Array<{ trip: Open; running: boolean }> = [];
  private lastModified: string | null = null;
  private writtenAt: number | undefined;

  constructor(transit: Service, feed: string, writer: StreamWriter) {
    this.transit = transit;
    this.feed = feed;
    this.writer = writer;
  }

  /** How many trips are held in memory. */
  get size(): number {
    return this.open.size;
  }

  /** One round. True: the feed answered with something new. */
  async record(now: number): Promise<boolean> {
    this.writtenAt ??= now;
    try {
      return await this.read(now);
    } finally {
      await this.flush(now);
    }
  }

  /** Writes the ended trips when it is time: also while the feed says nothing new, or is gone. */
  async flush(now: number): Promise<void> {
    if (this.ended.length >= WRITE_AT || now - (this.writtenAt ?? now) >= WRITE_EVERY_MS)
      await this.write(now);
  }

  private async read(now: number): Promise<boolean> {
    const res = await this.transit.get(`/internal/gtfs-rt/${this.feed}`);
    if (!res) return false;
    const modified = res.headers.get("last-modified");
    if (modified !== null && modified === this.lastModified) {
      await res.body?.cancel();
      return true;
    }
    const { timestamp, trips } = readTripUpdates(Buffer.from(await res.arrayBuffer()));
    this.lastModified = modified;
    const feedAt = timestamp || Math.round(now / 1000);
    const feedDate = new Date(feedAt * 1000);
    const today = feedDate.toISOString().slice(0, 10).replaceAll("-", "");
    const night = feedDate.getUTCHours() < NIGHT_ENDS;
    for (const next of trips) {
      // (undated cancellations are mostly Renfe's long-distance trains, which run by day)
      if (!next.date && night && next.rel !== CANCELLED) continue;
      next.date ||= today;
      const said = Math.min(next.said || feedAt, feedAt, Math.round(now / 1000));
      const key = keyOf(next);
      const known = this.open.get(key);
      if (!known) {
        this.open.set(key, {
          update: next,
          seenAt: now,
          changedAt: now,
          saidAt: said,
          changeSaidAt: said,
          written: false,
        });
        continue;
      }
      known.seenAt = now;
      // (an older copy knows less)
      if (said < known.saidAt) continue;
      const update = mergeTrip(known.update, next, known.saidAt);
      known.saidAt = said;
      const changed = !same(known.update, update);
      // (also when only `ahead` is new: a stop left the feed)
      known.update = update;
      if (!changed) continue;
      known.changedAt = now;
      known.changeSaidAt = said;
      known.written = false;
    }
    for (const [key, trip] of this.open) {
      const gone = now - trip.seenAt >= GONE_MS;
      const last = lastTime(trip.update) * 1000;
      const done = last > 0 && now - Math.max(last, trip.changedAt) >= DONE_MS;
      if ((gone || done) && !trip.written) {
        trip.written = true;
        this.ended.push({ trip: { ...trip }, running: false });
      }
      if (gone) this.open.delete(key);
    }
    return true;
  }

  /** Before the service stops: also what is known of the trips that are still running. */
  async stop(now: number): Promise<void> {
    for (const trip of this.open.values())
      if (!trip.written) this.ended.push({ trip, running: true });
    await this.write(now);
  }

  private async write(now: number): Promise<void> {
    this.writtenAt = now;
    if (!this.ended.length) return;
    if (this.writer.begins(now)) this.patterns = new Map();
    const lines: Array<PatternLine | TripLine> = [];
    for (const { trip, running } of this.ended) {
      const { update: u, changeSaidAt } = trip;
      const key = JSON.stringify([u.route, u.stops]);
      let pattern = this.patterns.get(key);
      if (pattern === undefined) {
        pattern = this.patterns.size;
        this.patterns.set(key, pattern);
        lines.push({ p: pattern, route: u.route, stops: u.stops });
      }
      const t = differences(u.times, 0);
      const d = differences(u.times, 1);
      const ahead = u.ahead?.filter(([i, seconds]) => {
        const time = u.times[i * 2] as number;
        return seconds > 0 || (time !== NONE && time <= changeSaidAt);
      });
      lines.push({
        trip: u.trip,
        date: u.date,
        ...(u.start && { start: u.start }),
        ...(u.rel && { rel: u.rel }),
        pattern,
        seen: changeSaidAt,
        ...(t && { t }),
        ...(d && { d }),
        ...(u.skipped.length && { skip: u.skipped }),
        ...(ahead?.length && { ahead }),
        ...(running && { open: 1 }),
      });
    }
    // (dropped only once they are written; the next try is a new file with patterns of its own)
    this.ended = this.ended.slice(-KEEP);
    if (await this.writer.append(lines, now)) this.ended = [];
  }
}
