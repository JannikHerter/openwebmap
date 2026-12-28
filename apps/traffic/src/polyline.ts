import type { Position } from "@openwebmap/shared";
import { distanceLonLatM, distanceM } from "@openwebmap/shared/geo";

export function lineLengthM(coords: Position[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    if (a && b) total += distanceM(a, b);
  }
  return total;
}

/** Douglas-Peucker-free cheap simplification: drops points closer than `minM` to the previous. */
export function thinLine(coords: Position[], minM: number): Position[] {
  if (coords.length <= 2) return coords;
  const out: Position[] = [coords[0] as Position];
  for (let i = 1; i < coords.length - 1; i++) {
    const p = coords[i] as Position;
    if (distanceM(out[out.length - 1] as Position, p) >= minM) out.push(p);
  }
  out.push(coords[coords.length - 1] as Position);
  return out;
}

/** The shape between `fromM` and `toM` along it, cut at exactly those distances. */
export function cutLine(shape: readonly Position[], fromM: number, toM: number): Position[] {
  const out: Position[] = [];
  let pos = 0;
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1] as Position;
    const b = shape[i] as Position;
    const len = distanceM(a, b);
    const start = pos;
    pos += len;
    if (pos < fromM || start > toM || len === 0) continue;
    const at = (m: number): Position => {
      const t = Math.max(0, Math.min(1, (m - start) / len));
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    if (!out.length) out.push(at(fromM));
    out.push(pos <= toM ? b : at(toM));
    if (pos >= toM) break;
  }
  return out.length >= 2 ? out : [];
}

/** Distance from a point to a polyline in metres (local equirectangular, fine for < 50 km). */
export function distanceToLineM(p: Position, line: Position[]): number {
  if (!line.length) return Number.POSITIVE_INFINITY;
  const k = Math.cos(((p[1] ?? 0) * Math.PI) / 180);
  const toXY = ([lon, lat]: Position): [number, number] => [
    (lon ?? 0) * k * 111_320,
    (lat ?? 0) * 110_540,
  ];
  const [px, py] = toXY(p);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < line.length; i++) {
    const [ax, ay] = toXY(line[i] as Position);
    const [bx, by] = toXY((line[i + 1] ?? line[i]) as Position);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

/**
 * Whether a matched shape jumps somewhere the input doesn't go: a long straight hop whose
 * middle is far from the input line. Valhalla splits a trace it can't follow (breakage) and
 * the parts come back as one shape, so a site on one bank of the IJ was "matched" across
 * the water. A long straight motorway stretch has its middle on the input line and passes.
 */
export function hasGap(shape: Position[], input: Position[], hopM = 800, offM = 150): boolean {
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1] as Position;
    const b = shape[i] as Position;
    if (distanceM(a, b) < hopM) continue;
    const mid: Position = [((a[0] ?? 0) + (b[0] ?? 0)) / 2, ((a[1] ?? 0) + (b[1] ?? 0)) / 2];
    if (distanceToLineM(mid, input) > offM) return true;
  }
  return false;
}

// --- compact lines ----------------------------------------------------------------------------

/**
 * A line as `[lon0, lat0, lon1, lat1, …]`. Events and lines that need full precision keep
 * the original doubles in 16 bytes per point. A `Position[]` uses about 75 bytes per point
 * because each pair has its own array.
 */
export type Coords = Float64Array;

/**
 * Most matched lines come from Valhalla's polyline6 and fit exactly in millionths of a
 * degree. A detector may also have an interpolated endpoint, or a feed more precision.
 * Those lines keep their original doubles. Read either form through the helpers below.
 */
export type StoredCoords = Coords | Int32Array;
const SHAPE_FACTOR = 1e6;
const scale = (coords: StoredCoords) => (coords instanceof Int32Array ? SHAPE_FACTOR : 1);

/** Writes only exact polyline6 coordinates. Discard the output on failure. */
export function packShape(line: readonly Position[], out: Int32Array): boolean {
  if (out.length !== line.length * 2) return false;
  for (let i = 0; i < line.length; i++) {
    const p = line[i] as Position;
    if (p.length !== 2) return false;
    out[2 * i] = Math.round(p[0] * SHAPE_FACTOR);
    out[2 * i + 1] = Math.round(p[1] * SHAPE_FACTOR);
    // Checking the stored integers also catches overflow and negative zero.
    if (
      !Object.is((out[2 * i] as number) / SHAPE_FACTOR, p[0]) ||
      !Object.is((out[2 * i + 1] as number) / SHAPE_FACTOR, p[1])
    )
      return false;
  }
  return true;
}

/**
 * Lines that expire together (one snapshot or site table) share 64 KiB buffers. A view
 * retains its block until the last line in it is gone. Never reuse a pool across polls.
 */
export class CoordPool {
  private packed = new Int32Array(0);
  private doubles = new Float64Array(0);
  private packedEnd = 0;
  private doublesEnd = 0;

  add(line: readonly Position[]): StoredCoords {
    const n = line.length * 2;
    if (this.packedEnd + n > this.packed.length) {
      this.packed = new Int32Array(Math.max(16_384, n));
      this.packedEnd = 0;
    }
    const packed = this.packed.subarray(this.packedEnd, this.packedEnd + n);
    if (packShape(line, packed)) {
      this.packedEnd += n;
      return packed;
    }
    if (this.doublesEnd + n > this.doubles.length) {
      this.doubles = new Float64Array(Math.max(8192, n));
      this.doublesEnd = 0;
    }
    const out = this.doubles.subarray(this.doublesEnd, this.doublesEnd + n);
    this.doublesEnd += n;
    return writeCoords(line, out);
  }
}

/** 2D only: `[lon, lat]` of each point (a third value would be dropped). */
export function toCoords(line: readonly Position[]): Coords {
  return writeCoords(line, new Float64Array(line.length * 2));
}

function writeCoords(line: readonly Position[], out: Coords): Coords {
  for (let i = 0; i < line.length; i++) {
    const p = line[i] as Position;
    out[2 * i] = p[0];
    out[2 * i + 1] = p[1];
  }
  return out;
}

export function toPositions(coords: StoredCoords): Position[] {
  const d = scale(coords);
  const out: Position[] = new Array(coords.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = [(coords[2 * i] as number) / d, (coords[2 * i + 1] as number) / d];
  return out;
}

export const pointCount = (coords: StoredCoords) => coords.length / 2;

/** Point `i` of a compact line. */
export function pointAt(coords: StoredCoords, i: number): Position {
  const d = scale(coords);
  return [(coords[2 * i] as number) / d, (coords[2 * i + 1] as number) / d];
}

/** Same as `bboxOfCoordinates(toPositions(coords))`. */
export function coordsBBox(coords: StoredCoords): [number, number, number, number] {
  let w = Number.POSITIVE_INFINITY;
  let s = Number.POSITIVE_INFINITY;
  let e = Number.NEGATIVE_INFINITY;
  let n = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < coords.length; i += 2) {
    const x = coords[i] as number;
    const y = coords[i + 1] as number;
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  const d = scale(coords);
  return [w / d, s / d, e / d, n / d];
}

/** Total length in metres, like `lineLengthM`. */
export function coordsLengthM(coords: StoredCoords): number {
  const d = scale(coords);
  let total = 0;
  for (let i = 2; i < coords.length; i += 2)
    total += distanceLonLatM(
      (coords[i - 2] as number) / d,
      (coords[i - 1] as number) / d,
      (coords[i] as number) / d,
      (coords[i + 1] as number) / d,
    );
  return total;
}

/** Whether two lines have the same points (as JSON would compare them). */
export function sameCoords(a: StoredCoords, b: StoredCoords): boolean {
  if (a.length !== b.length) return false;
  const da = scale(a);
  const db = scale(b);
  for (let i = 0; i < a.length; i++) {
    const x = (a[i] as number) / da;
    const y = (b[i] as number) / db;
    // JSON writes NaN and ±Infinity as null
    if (x !== y && (Number.isFinite(x) || Number.isFinite(y))) return false;
  }
  return true;
}

/**
 * `thinLine(toPositions(coords), minM).map((p) => round(p[0], p[1]))` without the
 * intermediate arrays: the points of a stored line as they go out in a response.
 */
export function thinCoords(
  coords: StoredCoords,
  minM: number,
  round: (lon: number, lat: number) => Position,
): Position[] {
  const d = scale(coords);
  const n = coords.length / 2;
  const out: Position[] = [];
  if (n <= 2 || !(minM > 0)) {
    for (let i = 0; i < n; i++)
      out.push(round((coords[2 * i] as number) / d, (coords[2 * i + 1] as number) / d));
    return out;
  }
  let lastX = (coords[0] as number) / d;
  let lastY = (coords[1] as number) / d;
  out.push(round(lastX, lastY));
  for (let i = 1; i < n - 1; i++) {
    const x = (coords[2 * i] as number) / d;
    const y = (coords[2 * i + 1] as number) / d;
    if (distanceLonLatM(lastX, lastY, x, y) >= minM) {
      out.push(round(x, y));
      lastX = x;
      lastY = y;
    }
  }
  out.push(round((coords[2 * n - 2] as number) / d, (coords[2 * n - 1] as number) / d));
  return out;
}
