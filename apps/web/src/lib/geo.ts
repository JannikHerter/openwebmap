export type LngLat = [lon: number, lat: number];

const R = 6_371_008.8;
const rad = Math.PI / 180;

export function distanceM(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: LngLat, b: LngLat): number {
  const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
  const x =
    Math.cos(a[1] * rad) * Math.sin(b[1] * rad) -
    Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

/** Decodes a polyline with precision 6 (Valhalla) into [lon, lat] pairs. */
export function decodePolyline6(encoded: string): LngLat[] {
  const coords: LngLat[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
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
    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

/** Encodes [lon, lat] pairs as a polyline with precision 6 (Valhalla). */
export function encodePolyline6(coords: LngLat[]): string {
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const put = (delta: number) => {
    let v = delta < 0 ? ~(delta << 1) : delta << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const [lon, lat] of coords) {
    const iLat = Math.round(lat * 1e6);
    const iLon = Math.round(lon * 1e6);
    put(iLat - prevLat);
    put(iLon - prevLon);
    prevLat = iLat;
    prevLon = iLon;
  }
  return out;
}

export interface Snap {
  /** Index of the segment start in the line. */
  index: number;
  /** Snapped point. */
  point: LngLat;
  /** Distance from the input point to the line in metres. */
  distanceM: number;
  /** Distance along the line from its start to the snapped point. */
  alongM: number;
}

/**
 * Snaps a point to a polyline: the nearest point and its distance in an equirectangular
 * projection around the point (fine near it), and how far along the line in great-circle
 * metres per stretch, as `cumulative` counts them.
 */
export function snapToLine(line: LngLat[], p: LngLat, fromIndex = 0, fromM = 0): Snap | undefined {
  if (line.length < 2) return undefined;
  const kx = Math.cos(p[1] * rad) * R * rad;
  const ky = R * rad;
  let best: Snap | undefined;
  let along = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i] as LngLat;
    const b = line[i + 1] as LngLat;
    const ax = (a[0] - p[0]) * kx;
    const ay = (a[1] - p[1]) * ky;
    const bx = (b[0] - p[0]) * kx;
    const by = (b[1] - p[1]) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    // along the line in the same metres as `cumulative` (the flat projection around `p` is
    // only for the nearest point and its distance: on a long line it is kilometres off)
    const segLen = distanceM(a, b);
    // only the line from `fromM` on
    if (along + segLen < fromM) {
      along += segLen;
      continue;
    }
    const tMin = segLen === 0 ? 0 : Math.max(0, (fromM - along) / segLen);
    const tt = len2 === 0 ? 0 : Math.max(tMin, Math.min(1, -(ax * dx + ay * dy) / len2));
    const px = ax + dx * tt;
    const py = ay + dy * tt;
    const d = Math.hypot(px, py);
    if (i >= fromIndex && (!best || d < best.distanceM)) {
      best = {
        index: i,
        point: [p[0] + px / kx, p[1] + py / ky],
        distanceM: d,
        alongM: along + segLen * tt,
      };
    }
    along += segLen;
  }
  return best;
}

export function lineLength(line: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++)
    total += distanceM(line[i - 1] as LngLat, line[i] as LngLat);
  return total;
}

/**
 * The line with points added on it wherever two neighbours are more than `maxGapM` apart
 * (evenly between them; the points it had stay as they are).
 */
export function densify(line: LngLat[], maxGapM: number): LngLat[] {
  const out: LngLat[] = [];
  for (const [i, b] of line.entries()) {
    const a = line[i - 1];
    if (a) {
      const parts = Math.ceil(distanceM(a, b) / maxGapM);
      for (let k = 1; k < parts; k++)
        out.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
    }
    out.push(b);
  }
  return out;
}

/** Cumulative distance at each vertex. */
export function cumulative(line: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++) {
    out.push((out[i - 1] as number) + distanceM(line[i - 1] as LngLat, line[i] as LngLat));
  }
  return out;
}

/** Point at a given distance along the line. */
export function pointAlong(
  line: LngLat[],
  cum: number[],
  meters: number,
): { point: LngLat; index: number } {
  if (meters <= 0) return { point: line[0] as LngLat, index: 0 };
  for (let i = 1; i < line.length; i++) {
    const c = cum[i] as number;
    if (c >= meters) {
      const prev = cum[i - 1] as number;
      const f = c === prev ? 0 : (meters - prev) / (c - prev);
      const a = line[i - 1] as LngLat;
      const b = line[i] as LngLat;
      return { point: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], index: i - 1 };
    }
  }
  return { point: line[line.length - 1] as LngLat, index: line.length - 2 };
}

export function bboxOf(line: LngLat[]): [number, number, number, number] {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (const [x, y] of line) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [w, s, e, n];
}

/** Even-odd ray casting over all rings (holes included). */
export function inPolygon(
  [x, y]: [number, number],
  rings: Array<Array<[number, number]>>,
): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
  }
  return inside;
}
