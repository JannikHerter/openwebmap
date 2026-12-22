import type { Position } from "@openwebmap/shared";
import type { Coords } from "./polyline.ts";
import type { MatchedEdge, MatchResult } from "./valhalla.ts";

/**
 * A map-matching result packed into one ArrayBuffer, for the matcher's in-memory cache: ~56
 * bytes per edge and 8 per shape point, against ~400 and ~75 as objects. `unpackMatch` gives
 * back a result equal to the packed one, field by field and bit by bit: anything that can't be
 * stored exactly (a missing number, a shape point that isn't a 6-decimal value) makes
 * `packMatch` return undefined, and the caller keeps the object instead.
 *
 * Layout: Float64 × 5 per edge (id, wayId, lengthM, speedKph, speedLimitKph or NaN), then
 * Int32 × 4 per edge (roadClass, use as indexes into a shared table or -1, begin and end shape
 * index), then the shape as Int32 pairs in millionths of a degree (Valhalla's precision).
 */
export interface PackedMatch {
  buf: ArrayBuffer;
  edges: number;
  points: number;
  lengthM: number;
}

const SHAPE_FACTOR = 1e6;

/** Road classes and uses: a handful of distinct strings, shared by all packed matches. */
const names: string[] = [];
const nameIndex = new Map<string, number>();

function nameId(name: string | undefined): number {
  if (name === undefined) return -1;
  let i = nameIndex.get(name);
  if (i === undefined) {
    i = names.push(name) - 1;
    nameIndex.set(name, i);
  }
  return i;
}

const isNumber = (v: unknown): v is number => typeof v === "number";
const isInt32 = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= -(2 ** 31) && (v as number) < 2 ** 31;

export function packMatch(m: MatchResult): PackedMatch | undefined {
  const edges = m.edges.length;
  const points = m.shape.length;
  if (!isNumber(m.lengthM)) return undefined;
  const buf = new ArrayBuffer(edges * 56 + points * 8);
  const f = new Float64Array(buf, 0, edges * 5);
  const i32 = new Int32Array(buf, edges * 40, edges * 4 + points * 2);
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
    f[5 * k] = e.id;
    f[5 * k + 1] = e.wayId;
    f[5 * k + 2] = e.lengthM;
    f[5 * k + 3] = e.speedKph;
    f[5 * k + 4] = e.speedLimitKph ?? Number.NaN;
    i32[4 * k] = nameId(e.roadClass);
    i32[4 * k + 1] = nameId(e.use);
    i32[4 * k + 2] = e.beginShapeIndex;
    i32[4 * k + 3] = e.endShapeIndex;
  }
  const s = edges * 4;
  for (let k = 0; k < points; k++) {
    const p = m.shape[k] as Position;
    // -0 would come back as 0 (Int32Array has no negative zero)
    if (p.length !== 2 || Object.is(p[0], -0) || Object.is(p[1], -0)) return undefined;
    const x = Math.round(p[0] * SHAPE_FACTOR);
    const y = Math.round(p[1] * SHAPE_FACTOR);
    // exactly what decoding Valhalla's polyline gave (an integer divided by 1e6), or nothing
    if (!isInt32(x) || !isInt32(y) || x / SHAPE_FACTOR !== p[0] || y / SHAPE_FACTOR !== p[1])
      return undefined;
    i32[s + 2 * k] = x;
    i32[s + 2 * k + 1] = y;
  }
  return { buf, edges, points, lengthM: m.lengthM };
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

/** A whole matched line for a flow snapshot. Only slow roads need the edge speeds. */
export interface FlowLine {
  coords: Coords;
  roadClass?: string;
  forEachEdge(visit: (id: number, speedKph: number) => void): void;
}

/**
 * Decode straight into the snapshot's coordinates, without a temporary object for
 * each point and edge. When the edges cover the whole line and share each endpoint,
 * connectedParts would rebuild the original shape and splitFlow keeps a single part
 * even below 20 m. Leave all other cases to the normal splitting logic.
 */
export function unpackFlowLine(p: PackedMatch): FlowLine | MatchResult {
  const i32 = new Int32Array(p.buf, p.edges * 40);
  let end = 0;
  for (let k = 0; k < p.edges; k++) {
    const next = i32[4 * k + 3] as number;
    if (i32[4 * k + 2] !== end || next < end) return unpackMatch(p);
    end = next;
  }
  if (p.points < 2 || end !== p.points - 1) return unpackMatch(p);

  const coords = new Float64Array(p.points * 2);
  const s = p.edges * 4;
  for (let k = 0; k < coords.length; k++) coords[k] = (i32[s + k] as number) / SHAPE_FACTOR;
  return {
    coords,
    roadClass: names[i32[0] as number],
    forEachEdge(visit) {
      const f = new Float64Array(p.buf, 0, p.edges * 5);
      for (let k = 0; k < p.edges; k++) visit(f[5 * k] as number, f[5 * k + 3] as number);
    },
  };
}

/** A fresh `MatchResult` (callers may keep or change it). Same key order as the client's. */
export function unpackMatch(p: PackedMatch): MatchResult {
  const f = new Float64Array(p.buf, 0, p.edges * 5);
  const i32 = new Int32Array(p.buf, p.edges * 40, p.edges * 4 + p.points * 2);
  const edges: MatchedEdge[] = new Array(p.edges);
  for (let k = 0; k < p.edges; k++) {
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
  const s = p.edges * 4;
  const shape: Position[] = new Array(p.points);
  for (let k = 0; k < p.points; k++)
    shape[k] = [
      (i32[s + 2 * k] as number) / SHAPE_FACTOR,
      (i32[s + 2 * k + 1] as number) / SHAPE_FACTOR,
    ];
  return { edges, shape, lengthM: p.lengthM };
}
