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
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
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
