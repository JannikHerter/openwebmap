import { LatLng, type LatLngLike, toLatLng, wrapLng } from "../base/latlng.ts";
import type { MVCArray } from "../base/mvc.ts";
import { toWorld } from "../map/projection.ts";
import { greatCircle, points } from "./spherical.ts";

/** Encoded polylines: the difference to the point before, in base 64 digits of 5 bits. */
export function encodePolyline(path: Array<[lat: number, lng: number]>, precision: number): string {
  const factor = 10 ** precision;
  let out = "";
  const last = [0, 0];
  for (const point of path)
    point.forEach((value, i) => {
      const now = Math.round(value * factor);
      const step = now - (last[i] as number);
      last[i] = now;
      let v = step < 0 ? -2 * step - 1 : 2 * step;
      for (; v >= 32; v = Math.floor(v / 32)) out += String.fromCharCode((v % 32) + 32 + 63);
      out += String.fromCharCode(v + 63);
    });
  return out;
}

export function decodePolyline(text: string, precision: number): Array<[lat: number, lng: number]> {
  const factor = 10 ** precision;
  const numbers: number[] = [];
  let value = 0;
  let scale = 1;
  for (const char of text) {
    const digit = char.charCodeAt(0) - 63;
    value += (digit % 32) * scale;
    scale *= 32;
    if (digit >= 32) continue;
    numbers.push(value % 2 ? -(value + 1) / 2 : value / 2);
    value = 0;
    scale = 1;
  }
  const path: Array<[number, number]> = [];
  let lat = 0;
  let lng = 0;
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    lat += numbers[i] as number;
    lng += numbers[i + 1] as number;
    path.push([lat / factor, lng / factor]);
  }
  return path;
}

/** `google.maps.geometry.encoding` */
export const encoding = {
  encodePath: (path: LatLngLike[] | MVCArray<LatLng>): string =>
    encodePolyline(
      points(path).map((p) => [p.lat(), p.lng()]),
      5,
    ),
  decodePath: (encoded: string): LatLng[] =>
    decodePolyline(encoded, 5).map(([lat, lng]) => new LatLng(lat, lng)),
};

interface Lines {
  getPath(): MVCArray<LatLng>;
  getPaths?(): MVCArray<MVCArray<LatLng>>;
  get(key: string): unknown;
}
const rings = (shape: Lines): LatLng[][] =>
  shape.getPaths
    ? shape
        .getPaths()
        .getArray()
        .map((r) => r.getArray())
    : [shape.getPath().getArray()];

/** `google.maps.geometry.poly` */
export const poly = {
  containsLocation(point: LatLngLike, polygon: Lines): boolean {
    const p = toLatLng(point);
    if (!p) return false;
    let inside = false;
    for (const ring of rings(polygon)) {
      const ps = ring.map((q) => ({ x: wrapLng(q.lng() - p.lng()), y: q.lat() - p.lat() }));
      for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) {
        const a = ps[i] as { x: number; y: number };
        const b = ps[j] as { x: number; y: number };
        // a side over the date line goes the short way round
        const bx = Math.abs(b.x - a.x) > 180 ? b.x + Math.sign(a.x - b.x) * 360 : b.x;
        if (a.y > 0 !== b.y > 0 && 0 < ((bx - a.x) * -a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
    }
    return inside;
  },

  /** `tolerance` in degrees, as documented. */
  isLocationOnEdge(point: LatLngLike, shape: Lines, tolerance = 1e-9): boolean {
    const p = toLatLng(point);
    if (!p) return false;
    const at = toWorld(p.lat(), 0);
    const limit = Math.max(tolerance, 1e-9) * (256 / 360);
    return rings(shape).some((ring) => {
      const closed = shape.getPaths && ring.length > 2 ? [...ring, ring[0] as LatLng] : ring;
      const line = shape.get("geodesic")
        ? closed.flatMap((q, i) => (i ? greatCircle(closed[i - 1] as LatLng, q) : [q]))
        : closed;
      const ps = line.map((q) => toWorld(q.lat(), wrapLng(q.lng() - p.lng())));
      return ps.some((b, i) => {
        const a = ps[i - 1] ?? b;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const length = dx * dx + dy * dy;
        const t = length
          ? Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / length))
          : 0;
        return Math.hypot(a.x + t * dx - at.x, a.y + t * dy - at.y) <= limit;
      });
    });
  },
};
