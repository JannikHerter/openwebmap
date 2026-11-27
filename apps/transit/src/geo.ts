/** Small geometry helpers (WGS84, distances in metres). */

export interface LatLon {
  lat: number;
  lon: number;
}

const R = 6_371_000;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Distance in metres for points a few km apart (local equirectangular projection, < 0.1 %
 * off at that range): for the hot loops.
 */
export function nearDistanceM(a: LatLon, b: LatLon): number {
  const kx = 111_320 * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const dx = (b.lon - a.lon) * kx;
  const dy = (b.lat - a.lat) * 110_574;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Metres per degree of longitude at a latitude (local equirectangular projection). */
export function metresPerDegLon(lat: number): number {
  return 111_320 * Math.cos(lat * RAD);
}
export const METRES_PER_DEG_LAT = 110_574;

/** Bounding box around a point: [minLat, minLon, maxLat, maxLon]. */
export function boxAround(p: LatLon, radiusM: number): [number, number, number, number] {
  const dLat = radiusM / METRES_PER_DEG_LAT;
  const dLon = radiusM / metresPerDegLon(p.lat);
  return [p.lat - dLat, p.lon - dLon, p.lat + dLat, p.lon + dLon];
}

/**
 * Closest point on segment a→b to p, in a local projection around p. Returns the fraction
 * along the segment (0..1) and the distance in metres.
 */
export function projectOnSegment(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
  kx: number,
): { t: number; distM: number } {
  const ky = METRES_PER_DEG_LAT;
  const ax = (aLon - pLon) * kx;
  const ay = (aLat - pLat) * ky;
  const bx = (bLon - pLon) * kx;
  const by = (bLat - pLat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { t, distM: Math.sqrt(x * x + y * y) };
}

/** Encodes [lat, lon] pairs as a Google polyline with the given precision (MOTIS uses 6/7). */
export function encodePolyline(
  points: ReadonlyArray<readonly [number, number]>,
  precision = 6,
): string {
  const factor = 10 ** precision;
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v * 2) : v * 2;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n = Math.floor(n / 32);
    }
    out += String.fromCharCode(n + 63);
  };
  for (const [lat, lon] of points) {
    const la = Math.round(lat * factor);
    const lo = Math.round(lon * factor);
    enc(la - prevLat);
    enc(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}

/** Decodes a Google polyline into [lat, lon] pairs. */
export function decodePolyline(s: string, precision = 6): Array<[number, number]> {
  const factor = 10 ** precision;
  const out: Array<[number, number]> = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 1;
    let b: number;
    do {
      b = s.charCodeAt(i++) - 63;
      result += (b & 0x1f) * shift;
      shift *= 32;
    } while (b >= 0x20);
    return result % 2 ? -(result + 1) / 2 : result / 2;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lat / factor, lon / factor]);
  }
  return out;
}
