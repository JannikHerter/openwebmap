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
export function fields(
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

/** The int32 whose varint ends at `end`. (A negative one has 10 bytes: too large for readVarint to be exact.) */
export function int32(buf: Uint8Array, end: number): number {
  let from = end - 1;
  while ((buf[from - 1] ?? 0) >= 0x80) from--;
  let value = 0;
  for (let i = 0; i < 5 && from + i < end; i++) value |= ((buf[from + i] ?? 0) & 0x7f) << (7 * i);
  return value;
}

// Write only the fields of the notices and checked predictions we construct.
function varint(value: number): number[] {
  const bytes = [];
  if (value < 0) {
    let v = BigInt.asUintN(64, BigInt(value));
    while (v >= 128n) {
      bytes.push(Number(v & 127n) + 128);
      v >>= 7n;
    }
    return [...bytes, Number(v)];
  }
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  return [...bytes, value];
}

/** A field of a protobuf message (GTFS-RT uses field numbers under 16 here). */
export function field(n: number, value: string | number | Uint8Array | Uint8Array[]): Buffer {
  if (typeof value === "number") return Buffer.from([8 * n, ...varint(value)]);
  const bytes =
    typeof value === "string"
      ? Buffer.from(value)
      : Array.isArray(value)
        ? Buffer.concat(value)
        : value;
  return Buffer.concat([Buffer.from([8 * n + 2, ...varint(bytes.length)]), bytes]);
}
