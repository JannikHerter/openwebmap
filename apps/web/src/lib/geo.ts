import { distanceM, EARTH_RADIUS_M } from "@openwebmap/shared/geo";

export type LngLat = [lon: number, lat: number];

/** Great-circle distance in metres between two [lon, lat] points (from @openwebmap/shared). */
export { distanceM };

const rad = Math.PI / 180;

export function bearingDeg(a: LngLat, b: LngLat): number {
  const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
  const x =
    Math.cos(a[1] * rad) * Math.sin(b[1] * rad) -
    Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

export interface Snap {
  /** Index of the segment start in the line. */
  index: number;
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
  return snapToPart(line, p, 0, line.length - 1, 0, fromIndex, fromM);
}

/** Segments [start, end), with the distance to the first one already counted. */
function snapToPart(
  line: LngLat[],
  p: LngLat,
  start: number,
  end: number,
  along: number,
  fromIndex = 0,
  fromM = 0,
): Snap | undefined {
  const kx = Math.cos(p[1] * rad) * EARTH_RADIUS_M * rad;
  const ky = EARTH_RADIUS_M * rad;
  let best: Snap | undefined;
  for (let i = start; i < end; i++) {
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

/**
 * For many points against one route (traffic reports, comparing two routes): skip whole
 * stretches whose bounding box is too far from the point. Check the rest in route order
 * with the same projection, distance sums and tie breaking as snapToLine.
 */
export function snapWithin(line: LngLat[], maxM: number) {
  const parts: Array<{ start: number; end: number; bounds: ReturnType<typeof bboxOf> }> = [];
  const cum = cumulative(line);
  const size = 32;
  for (let start = 0; start < line.length - 1; start += size) {
    const end = Math.min(start + size, line.length - 1);
    parts.push({ start, end, bounds: bboxOf(line.slice(start, end + 1)) });
  }
  // Pad only the box test for rounding. The exact test below is inclusive at maxM.
  const dy = (maxM + 1) / (EARTH_RADIUS_M * rad);
  return (p: LngLat): Snap | undefined => {
    const dx = dy / Math.cos(p[1] * rad);
    let best: Snap | undefined;
    for (const { start, end, bounds } of parts) {
      if (
        p[1] + dy < bounds[1] ||
        p[1] - dy > bounds[3] ||
        p[0] + dx < bounds[0] ||
        p[0] - dx > bounds[2]
      )
        continue;
      const snap = snapToPart(line, p, start, end, cum[start] ?? 0);
      if (snap && snap.distanceM <= maxM && (!best || snap.distanceM < best.distanceM)) best = snap;
    }
    return best;
  };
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

/** First segment ending at or beyond this distance, or the last vertex if past the end.
 * Equal distances at repeated vertices belong to the first such segment, as on Android. */
export function firstSegment(cum: number[], meters: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((cum[mid + 1] as number) >= meters) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Point at a given distance along the line. */
export function pointAlong(
  line: LngLat[],
  cum: number[],
  meters: number,
  fromIndex?: number,
): { point: LngLat; index: number } {
  if (meters <= 0) return { point: line[0] as LngLat, index: 0 };
  // Ordered samples can continue from their last segment. A single lookup can start anywhere.
  const start = fromIndex ?? firstSegment(cum, meters);
  for (let i = start + 1; i < line.length; i++) {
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

/** "lon,lat" (as in `?place=`) → a position, or undefined for anything else. */
export function parseLngLat(text: string): [number, number] | undefined {
  // Number("") is 0: an empty part (",", "6.9,") is no coordinate
  const parts = text.split(",");
  if (parts.length !== 2 || parts.some((p) => !p.trim())) return undefined;
  const [lon, lat] = parts.map(Number);
  if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat))
    return undefined;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return undefined;
  return [lon, lat];
}
