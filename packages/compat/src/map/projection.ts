import { LatLng, type LatLngLike, Point, toLatLng, wrapLng } from "../base/latlng.ts";

/** The world is 256 px wide at zoom 0 (MapLibre's is 512: its zoom is ours minus one). */
export const TILE = 256;
/** Where the square world ends. */
export const MAX_LAT = 85.0511287798066;

export interface Xy {
  x: number;
  y: number;
}

/** World coordinates: 0–256 from the date line east, and from the top of the world down. */
export function toWorld(lat: number, lng: number): Xy {
  const sin = Math.sin((Math.max(-89.99, Math.min(89.99, lat)) * Math.PI) / 180);
  return {
    x: TILE * (0.5 + lng / 360),
    y: TILE * (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)),
  };
}

export function fromWorld(x: number, y: number): { lat: number; lng: number } {
  const n = Math.PI * (1 - (2 * y) / TILE);
  return { lat: (Math.atan(Math.sinh(n)) * 180) / Math.PI, lng: (x / TILE - 0.5) * 360 };
}

/** `map.getProjection()`: between positions and world coordinates (Web Mercator). */
export const mercator = {
  fromLatLngToPoint(latLng: LatLngLike, point?: Point): Point | null {
    const p = toLatLng(latLng);
    if (!p) return null;
    const w = toWorld(p.lat(), p.lng());
    if (!point) return new Point(w.x, w.y);
    point.x = w.x;
    point.y = w.y;
    return point;
  },
  fromPointToLatLng(point: Xy | null, noClampNoWrap?: boolean): LatLng | null {
    if (!point) return null;
    const p = fromWorld(point.x, point.y);
    return new LatLng(p.lat, noClampNoWrap ? p.lng : wrapLng(p.lng), noClampNoWrap);
  },
};
export type Projection = typeof mercator;
