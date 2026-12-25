// A feed between two uses: every parsed file on its own, compressed, outside V8's heap.
//
// Europe has about a thousand sharing systems, and as objects they are ~0.8 MB each: more than
// the heap the service gets. Queries touch a few of them. So the poller packs what it parsed,
// the store keeps those bytes (~50 KB per system) with an outline that says where the system
// is, and unpacks a system when a query comes near it (store.ts).

import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type {
  BBox,
  GeofencingZones,
  MultiPolygon,
  ParsedFeed,
  StationInformation,
  VehicleStatus,
  VehicleType,
} from "./types.ts";

/** What the files of a feed become; the rest of a ParsedFeed are a few numbers. */
export const PARTS = [
  "systemInformation",
  "vehicleTypes",
  "stationInformation",
  "stationStatus",
  "vehicleStatus",
  "geofencingZones",
] as const;
export type Part = (typeof PARTS)[number];
/** When the files are from. */
export type FeedTimes = Omit<ParsedFeed, Part>;

/**
 * Which vehicles stand where, and how many at a station, is kept this long at most, counted from the
 * fetch or, if that is older, from the file's own last_updated. Bolt's licence asks for it
 * (docs/data-sources/transit.md#bike-and-scooter-sharing-gbfs), and older numbers help nobody.
 */
const MAX_STATUS_AGE_S = 900;
/** The poller asks for every file again after this long, whatever its ttl. */
export const MAX_INTERVAL_S = 3600;
/** How often what got too old is deleted (GbfsStore.dropOld): it isn't used for this long before. */
export const DROP_EVERY_S = 10;

/** How long a status is kept. Only a ttl of more than MAX_STATUS_AGE_S makes that longer. */
export function maxStatusAgeS(ttlS = 0): number {
  return Math.max(MAX_STATUS_AGE_S, Math.min(ttlS, MAX_INTERVAL_S));
}

/** Entries unpacked in one go: 1–2 ms, the event loop gets its turn in between. */
const CHUNK = 1000;

export interface PackedPart {
  /** A list in chunks of its entries, anything else in one. */
  chunks: Array<{ bytes: Uint8Array<ArrayBuffer>; rawBytes: number }>;
  list: boolean;
  /** Size of all chunks unpacked, about half of what the objects take. */
  rawBytes: number;
  /** Entries of a list, or geofencing zones. */
  count: number;
  /** Where the stations or vehicles are. */
  area?: Area;
  /** Vehicle types: one of them is a car. */
  cars?: true;
  /** System information: the system's name. */
  name?: string;
}

/** The changes of one poll; null: the feed no longer has this file. */
export interface FeedUpdate {
  parts: Partial<Record<Part, PackedPart | null>>;
  times: FeedTimes;
}

/** Splits freshly parsed files off a feed and packs them. */
export function packFeed(feed: ParsedFeed): FeedUpdate {
  const times: ParsedFeed = { ...feed };
  const parts: FeedUpdate["parts"] = {};
  for (const part of PARTS) {
    if (feed[part] !== undefined) parts[part] = pack(part, feed);
    delete times[part];
  }
  return { parts, times };
}

function pack(part: Part, feed: ParsedFeed): PackedPart {
  // nothing asks for the vehicles' ids, and random ones are 40 % of what packed vehicles take
  const value =
    part === "vehicleStatus"
      ? feed.vehicleStatus?.map(({ id: _, homeStationId: __, ...v }) => v)
      : feed[part];
  const list = Array.isArray(value);
  const chunks: PackedPart["chunks"] = [];
  let rawBytes = 0;
  const add = (v: unknown) => {
    // (JSON packs to two thirds of what v8.serialize does: coordinates are short decimals)
    const raw = Buffer.from(JSON.stringify(withRings(part, v, (ring) => Array.from(ring))));
    rawBytes += raw.length;
    const level = { [constants.ZSTD_c_compressionLevel]: 1 };
    // a copy of just these bytes: zlib's buffer is larger, or shared with others
    const bytes = new Uint8Array(zstdCompressSync(raw, { params: level }));
    chunks.push({ bytes, rawBytes: raw.length });
  };
  if (list) for (let i = 0; i < value.length; i += CHUNK) add(value.slice(i, i + CHUNK));
  else add(value);
  const packed: PackedPart = { chunks, list, rawBytes, count: list ? value.length : 0 };
  if (part === "stationInformation" || part === "vehicleStatus")
    packed.area = areaOf(value as Array<StationInformation | VehicleStatus>);
  if (part === "vehicleTypes" && (value as VehicleType[]).some((t) => t.formFactor === "CAR"))
    packed.cars = true;
  if (part === "systemInformation") packed.name = feed.systemInformation?.name ?? "";
  if (part === "geofencingZones") packed.count = feed.geofencingZones?.zones.length ?? 0;
  return packed;
}

/** Unpacks a file; `pause` is awaited between chunks. */
export async function unpack(
  part: Part,
  p: PackedPart,
  pause: () => Promise<void>,
): Promise<unknown> {
  const values: unknown[] = [];
  for (const { bytes, rawBytes } of p.chunks) {
    // (all of it fits in one buffer, instead of pieces of 16 KB)
    const raw = zstdDecompressSync(bytes, { chunkSize: rawBytes + 64 });
    values.push(withRings(part, JSON.parse(raw.toString()), (ring) => Float64Array.from(ring)));
    await pause();
  }
  return p.list ? values.flat(1) : values[0];
}

/** A part (or a chunk of it) with its polygons' rings as `to` makes them: JSON has no typed arrays. */
function withRings(part: Part, value: unknown, to: (ring: Float64Array) => ArrayLike<number>) {
  const convert = (m: MultiPolygon) => ({
    ...m,
    polygons: m.polygons.map((p) => ({ ...p, rings: p.rings.map(to) })),
  });
  if (part === "stationInformation")
    return (value as StationInformation[]).map((s) =>
      s.area ? { ...s, area: convert(s.area) } : s,
    );
  if (part === "geofencingZones") {
    const g = value as GeofencingZones;
    return { ...g, zones: g.zones.map((z) => ({ ...z, geometry: convert(z.geometry) })) };
  }
  return value;
}

const CELL_DEG = 0.05; // ≈5.5 km north–south
const COLS = 7201; // -180° to 180°
const cellOf = (row: number, col: number) => row * COLS + col;
const rowOf = (lat: number) => Math.floor((lat + 90) / CELL_DEG);
const colOf = (lon: number) => Math.floor((lon + 180) / CELL_DEG);

/** Where something is: a national operator's box covers a country, its cells only the cities. */
export interface Area {
  bbox: BBox;
  /** Occupied cells, ascending. */
  cells: Uint32Array<ArrayBuffer>;
}

/** Vehicles without a position stand at a station: the stations' area has them. */
export function areaOf(points: Iterable<{ lat?: number; lon?: number }>): Area {
  const bbox: BBox = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  const cells = new Set<number>();
  for (const { lat, lon } of points) {
    if (lat === undefined || lon === undefined) continue;
    bbox[0] = Math.min(bbox[0], lon);
    bbox[1] = Math.min(bbox[1], lat);
    bbox[2] = Math.max(bbox[2], lon);
    bbox[3] = Math.max(bbox[3], lat);
    cells.add(cellOf(rowOf(lat), colOf(lon)));
  }
  return { bbox, cells: Uint32Array.from(cells).sort() };
}

/** Whether something of the area may lie in the box. */
export function areaTouches(a: Area, [x0, y0, x1, y1]: BBox): boolean {
  const b = a.bbox;
  if (x1 < b[0] || x0 > b[2] || y1 < b[1] || y0 > b[3]) return false;
  const c0 = colOf(Math.max(x0, b[0]));
  const c1 = colOf(Math.min(x1, b[2]));
  const r1 = rowOf(Math.min(y1, b[3]));
  for (let r = rowOf(Math.max(y0, b[1])); r <= r1; r++) {
    // the first occupied cell from the row's western end on
    let lo = 0;
    let hi = a.cells.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((a.cells[mid] as number) < cellOf(r, c0)) lo = mid + 1;
      else hi = mid;
    }
    if (lo < a.cells.length && (a.cells[lo] as number) <= cellOf(r, c1)) return true;
  }
  return false;
}
