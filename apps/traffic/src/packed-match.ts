import { packShape, toPositions } from "./polyline.ts";
import type { MatchedEdge, MatchResult } from "./valhalla.ts";

/**
 * A map-matching result as the matcher keeps it in SQLite: ~60 bytes per edge and 8 per shape
 * point, against ~200 and ~22 as JSON, and read without a parser. `unpackMatch` gives back a
 * result equal to the packed one, field by field and bit by bit: anything that can't be stored
 * exactly (a missing number, a shape point that isn't a 6-decimal value) makes `packMatch` return
 * undefined, and the caller keeps the JSON instead.
 *
 * Layout, in this machine's byte order (little endian everywhere we run): Float64 × 3 (edges,
 * points, lengthM), then Float64 × 5 per edge (id, wayId, lengthM, speedKph, speedLimitKph or
 * NaN), then Int32 × 4 per edge (roadClass, use as indexes into the names or -1, begin and end
 * shape index), then the shape as Int32 pairs in millionths of a degree (Valhalla's precision),
 * then the names as JSON.
 */
const HEADER = 3;

const isNumber = (v: unknown): v is number => typeof v === "number";
const isInt32 = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= -(2 ** 31) && (v as number) < 2 ** 31;

export function packMatch(m: MatchResult): Uint8Array | undefined {
  const edges = m.edges.length;
  const points = m.shape.length;
  if (!isNumber(m.lengthM)) return undefined;
  const names: string[] = [];
  const nameId = (name: string | undefined) => {
    if (name === undefined) return -1;
    const known = names.indexOf(name);
    return known < 0 ? names.push(name) - 1 : known;
  };
  const f = new Float64Array(HEADER + edges * 5);
  f.set([edges, points, m.lengthM]);
  const i32 = new Int32Array(edges * 4 + points * 2);
  for (let k = 0; k < edges; k++) {
    const e = m.edges[k] as MatchedEdge;
    const keys = Object.keys(e);
    // only the fields the client writes, nothing unknown that unpacking would lose
    for (const key of keys) if (!EDGE_KEYS.has(key)) return undefined;
    if (
      !isNumber(e.id) ||
      !isNumber(e.wayId) ||
      !isNumber(e.lengthM) ||
      !isNumber(e.speedKph) ||
      (e.speedLimitKph !== undefined &&
        !(isNumber(e.speedLimitKph) && !Number.isNaN(e.speedLimitKph))) ||
      (e.roadClass !== undefined && typeof e.roadClass !== "string") ||
      (e.use !== undefined && typeof e.use !== "string") ||
      !isInt32(e.beginShapeIndex) ||
      !isInt32(e.endShapeIndex)
    )
      return undefined;
    f[HEADER + 5 * k] = e.id;
    f[HEADER + 5 * k + 1] = e.wayId;
    f[HEADER + 5 * k + 2] = e.lengthM;
    f[HEADER + 5 * k + 3] = e.speedKph;
    f[HEADER + 5 * k + 4] = e.speedLimitKph ?? Number.NaN;
    i32[4 * k] = nameId(e.roadClass);
    i32[4 * k + 1] = nameId(e.use);
    i32[4 * k + 2] = e.beginShapeIndex;
    i32[4 * k + 3] = e.endShapeIndex;
  }
  if (!packShape(m.shape, i32.subarray(edges * 4))) return undefined;
  return Buffer.concat([
    new Uint8Array(f.buffer),
    new Uint8Array(i32.buffer),
    Buffer.from(JSON.stringify(names)),
  ]);
}

const EDGE_KEYS = new Set([
  "id",
  "wayId",
  "lengthM",
  "speedKph",
  "speedLimitKph",
  "roadClass",
  "use",
  "beginShapeIndex",
  "endShapeIndex",
]);

/** A fresh `MatchResult` (callers may keep or change it). Same key order as the client's. */
export function unpackMatch(packed: Uint8Array): MatchResult {
  // SQLite's blobs start at 0 of a buffer of their own; anything else is copied to be aligned
  const bytes = packed.byteOffset % 8 ? new Uint8Array(packed) : packed;
  const [edgeCount, points, lengthM] = new Float64Array(
    bytes.buffer,
    bytes.byteOffset,
    HEADER,
  ) as unknown as [number, number, number];
  const f = new Float64Array(bytes.buffer, bytes.byteOffset + HEADER * 8, edgeCount * 5);
  const i32 = new Int32Array(bytes.buffer, f.byteOffset + f.byteLength, edgeCount * 4 + points * 2);
  const namesAt = i32.byteOffset + i32.byteLength;
  const names = JSON.parse(
    Buffer.from(bytes.buffer, namesAt, bytes.byteOffset + bytes.length - namesAt).toString(),
  ) as string[];
  const edges: MatchedEdge[] = new Array(edgeCount);
  for (let k = 0; k < edgeCount; k++) {
    const limit = f[5 * k + 4] as number;
    const roadClass = i32[4 * k] as number;
    const use = i32[4 * k + 1] as number;
    const edge = {
      id: f[5 * k] as number,
      wayId: f[5 * k + 1] as number,
      lengthM: f[5 * k + 2] as number,
      speedKph: f[5 * k + 3] as number,
    } as MatchedEdge;
    if (!Number.isNaN(limit)) edge.speedLimitKph = limit;
    if (roadClass >= 0) edge.roadClass = names[roadClass] as string;
    if (use >= 0) edge.use = names[use] as string;
    edge.beginShapeIndex = i32[4 * k + 2] as number;
    edge.endShapeIndex = i32[4 * k + 3] as number;
    edges[k] = edge;
  }
  const shape = toPositions(i32.subarray(edgeCount * 4));
  return { edges, shape, lengthM };
}
