// The part of GTFS-Realtime the archive keeps: the stop times and cancellations of the
// timetable's trips. What could be about a person never gets further than here: which vehicle ran
// a trip (with a duty roster that is a driver's day; some feeds send licence plates, and some
// name an entity after its vehicle), and trips added to the timetable (for a dial-a-ride bus that
// is where one passenger got on). Alerts and positions aren't needed.

/** Per stop: when it arrived and left (Unix seconds) and how late (seconds), NONE if unknown. */
export const NONE = -(2 ** 31);
export const PER_STOP = 4;

/**
 * `ScheduleRelationship` of the timetable's own trips: as scheduled, cancelled, replaced, deleted.
 * All others are trips that somebody added.
 */
const PLANNED = new Set([0, 3, 5, 7]);

export interface TripUpdate {
  trip: string;
  route: string;
  /** Day of the timetable, "20261224" ("" if the feed doesn't say). */
  date: string;
  /** Start time, for trips that run every few minutes instead of by a timetable. */
  start: string;
  /** `TripDescriptor.ScheduleRelationship`: 0 as scheduled, 3 cancelled … */
  rel: number;
  /** Per stop: its sequence number in the trip ("12") and id: "12 3979920", "12" or " 3979920". */
  stops: string[];
  /** PER_STOP numbers per stop: arrival, its delay, departure, its delay. */
  times: Int32Array;
  /** Stops the trip doesn't serve (index into `stops`). */
  skipped: number[];
  /** Set by `mergeTrip`, see `TripLine.ahead`. */
  ahead?: Array<[index: number, seconds: number]>;
}

/** Reads the fields of a protobuf message that is known to be well-formed (the relay checked). */
class Reader {
  readonly buf: Buffer;
  pos: number;
  readonly end: number;
  num = 0;
  wire = 0;
  constructor(buf: Buffer, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }
  next(): boolean {
    if (this.pos >= this.end) return false;
    const key = this.varint();
    this.num = Math.floor(key / 8);
    this.wire = key % 8;
    return true;
  }
  /** An int32 or int64, or an unsigned or enum value (exact up to 2^53). */
  varint(): number {
    let lo = 0;
    let scale = 1;
    let bits = 0n;
    for (let i = 0; ; i++) {
      if (this.pos >= this.end || i > 9) throw new Error("broken varint");
      const b = this.buf[this.pos++] as number;
      if (i < 7) lo += (b & 0x7f) * scale;
      else bits |= BigInt(b & 0x7f) << BigInt(7 * i);
      scale *= 128;
      if (b < 0x80) return bits === 0n ? lo : Number(BigInt.asIntN(64, bits | BigInt(lo)));
    }
  }
  message(): Reader {
    const length = this.varint();
    const from = this.pos;
    this.pos += length;
    if (this.pos > this.end) throw new Error("broken message");
    return new Reader(this.buf, from, this.pos);
  }
  text(): string {
    const m = this.message();
    return this.buf.toString("utf8", m.pos, m.end);
  }
  skip(): void {
    if (this.wire === 0) this.varint();
    else if (this.wire === 2) this.message();
    else if (this.wire === 1) this.pos += 8;
    else if (this.wire === 5) this.pos += 4;
    else throw new Error("broken field");
  }
}

/** A stop's arrival or departure into times[at], times[at + 1]. */
function stopEvent(r: Reader, times: number[], at: number): void {
  while (r.next()) {
    if (r.num === 1 && r.wire === 0) times[at + 1] = r.varint();
    else if (r.num === 2 && r.wire === 0) times[at] = r.varint() || NONE;
    else r.skip();
  }
}

function tripUpdate(r: Reader): TripUpdate {
  const out = { trip: "", route: "", date: "", start: "", rel: 0 };
  const stops: string[] = [];
  const times: number[] = [];
  const skipped: number[] = [];
  while (r.next()) {
    if (r.num === 1 && r.wire === 2) {
      const d = r.message();
      while (d.next()) {
        if (d.num === 1 && d.wire === 2) out.trip = d.text();
        else if (d.num === 2 && d.wire === 2) out.start = d.text();
        else if (d.num === 3 && d.wire === 2) out.date = d.text();
        else if (d.num === 4 && d.wire === 0) out.rel = d.varint();
        else if (d.num === 5 && d.wire === 2) out.route = d.text();
        else d.skip();
      }
    } else if (r.num === 2 && r.wire === 2) {
      const s = r.message();
      const at = times.length;
      let sequence = "";
      let id = "";
      let rel = 0;
      times.push(NONE, NONE, NONE, NONE);
      while (s.next()) {
        if (s.num === 1 && s.wire === 0) sequence = String(s.varint());
        else if (s.num === 2 && s.wire === 2) stopEvent(s.message(), times, at);
        else if (s.num === 3 && s.wire === 2) stopEvent(s.message(), times, at + 2);
        else if (s.num === 4 && s.wire === 2) id = s.text();
        else if (s.num === 5 && s.wire === 0) rel = s.varint();
        else s.skip();
      }
      if (rel === 1) skipped.push(stops.length);
      stops.push(id ? `${sequence} ${id}` : sequence);
    } else r.skip();
  }
  return { ...out, stops, times: Int32Array.from(times), skipped };
}

/** The trip updates of a feed, and the time in its header (Unix seconds, 0: none). */
export function readTripUpdates(buf: Buffer): { timestamp: number; trips: TripUpdate[] } {
  const r = new Reader(buf);
  let timestamp = 0;
  const trips: TripUpdate[] = [];
  while (r.next()) {
    if (r.num === 1 && r.wire === 2) {
      const h = r.message();
      while (h.next()) {
        if (h.num === 3 && h.wire === 0) timestamp = h.varint();
        else h.skip();
      }
    } else if (r.num === 2 && r.wire === 2) {
      const e = r.message();
      let deleted = false;
      let trip: TripUpdate | undefined;
      while (e.next()) {
        if (e.num === 2 && e.wire === 0) deleted = e.varint() !== 0;
        else if (e.num === 3 && e.wire === 2) trip = tripUpdate(e.message());
        else e.skip();
      }
      if (trip?.trip && PLANNED.has(trip.rel) && !deleted) trips.push(trip);
    } else r.skip();
  }
  return { timestamp, trips };
}
