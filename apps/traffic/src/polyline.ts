import type { Position } from "@openwebmap/shared";

/** Decodes a Google-style encoded polyline (Valhalla uses precision 6). Returns [lon, lat]. */
export function decodePolyline(encoded: string, precision = 6): Position[] {
  const factor = 10 ** precision;
  const coords: Position[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  const next = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };

  while (index < encoded.length) {
    lat += next();
    lon += next();
    coords.push([lon / factor, lat / factor]);
  }
  return coords;
}

const EARTH_RADIUS_M = 6_371_008.8;

export function haversineM(a: Position, b: Position): number {
  return haversineLonLatM(a[0], a[1], b[0], b[1]);
}

/** `haversineM` without the arrays (same arithmetic, so the same result to the last bit). */
export function haversineLonLatM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lineLengthM(coords: Position[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    if (a && b) total += haversineM(a, b);
  }
  return total;
}

/** Douglas-Peucker-free cheap simplification: drops points closer than `minM` to the previous. */
export function thinLine(coords: Position[], minM: number): Position[] {
  if (coords.length <= 2) return coords;
  const out: Position[] = [coords[0] as Position];
  for (let i = 1; i < coords.length - 1; i++) {
    const p = coords[i] as Position;
    if (haversineM(out[out.length - 1] as Position, p) >= minM) out.push(p);
  }
  out.push(coords[coords.length - 1] as Position);
  return out;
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
    if (haversineM(a, b) < hopM) continue;
    const mid: Position = [((a[0] ?? 0) + (b[0] ?? 0)) / 2, ((a[1] ?? 0) + (b[1] ?? 0)) / 2];
    if (distanceToLineM(mid, input) > offM) return true;
  }
  return false;
}

// --- compact lines ----------------------------------------------------------------------------

/**
 * A line as `[lon0, lat0, lon1, lat1, …]`. What the service keeps for minutes (flow segments,
 * events) is stored like this: 16 bytes per point instead of ~75 for a `Position[]` (an array
 * object per point), with the same doubles, so everything computed from it is unchanged.
 */
export type Coords = Float64Array;

/** 2D only: `[lon, lat]` of each point (a third value would be dropped). */
export function toCoords(line: readonly Position[]): Coords {
  const out = new Float64Array(line.length * 2);
  for (let i = 0; i < line.length; i++) {
    const p = line[i] as Position;
    out[2 * i] = p[0];
    out[2 * i + 1] = p[1];
  }
  return out;
}

export function toPositions(coords: Coords): Position[] {
  const out: Position[] = new Array(coords.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = [coords[2 * i] as number, coords[2 * i + 1] as number];
  return out;
}

export const pointCount = (coords: Coords) => coords.length / 2;

/** Point `i` of a compact line. */
export const pointAt = (coords: Coords, i: number): Position => [
  coords[2 * i] as number,
  coords[2 * i + 1] as number,
];

/** Same as `bboxOfCoordinates(toPositions(coords))`. */
export function coordsBBox(coords: Coords): [number, number, number, number] {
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
  return [w, s, e, n];
}

/** Total length in metres, like `lineLengthM`. */
export function coordsLengthM(coords: Coords): number {
  let total = 0;
  for (let i = 2; i < coords.length; i += 2)
    total += haversineLonLatM(
      coords[i - 2] as number,
      coords[i - 1] as number,
      coords[i] as number,
      coords[i + 1] as number,
    );
  return total;
}

/** Whether two lines have the same points (as JSON would compare them). */
export function sameCoords(a: Coords, b: Coords): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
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
  coords: Coords,
  minM: number,
  round: (lon: number, lat: number) => Position,
): Position[] {
  const n = coords.length / 2;
  const out: Position[] = [];
  if (n <= 2 || !(minM > 0)) {
    for (let i = 0; i < n; i++)
      out.push(round(coords[2 * i] as number, coords[2 * i + 1] as number));
    return out;
  }
  let lastX = coords[0] as number;
  let lastY = coords[1] as number;
  out.push(round(lastX, lastY));
  for (let i = 1; i < n - 1; i++) {
    const x = coords[2 * i] as number;
    const y = coords[2 * i + 1] as number;
    if (haversineLonLatM(lastX, lastY, x, y) >= minM) {
      out.push(round(x, y));
      lastX = x;
      lastY = y;
    }
  }
  out.push(round(coords[2 * n - 2] as number, coords[2 * n - 1] as number));
  return out;
}
