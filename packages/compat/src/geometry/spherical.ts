import { LatLng, type LatLngLike, toLatLng, wrapLng } from "../base/latlng.ts";
import type { MVCArray } from "../base/mvc.ts";

/** `google.maps.geometry.spherical`: the Earth as a ball of this radius, as in the API. */
export const EARTH_RADIUS = 6378137;

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

type Path = LatLngLike[] | MVCArray<LatLng>;
export const points = (path: Path): LatLng[] =>
  (Array.isArray(path) ? path : path.getArray()).flatMap((p) => toLatLng(p) ?? []);

function need(p: LatLngLike): LatLng {
  const at = toLatLng(p);
  if (!at) throw new Error("InvalidValueError: not a LatLng or LatLngLiteral");
  return at;
}

/** The angle between two points, seen from the middle of the Earth. */
export function angle(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat() - a.lat());
  const dLng = rad(b.lng() - a.lng());
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat())) * Math.cos(rad(b.lat())) * Math.sin(dLng / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function signedArea(path: Path, radius: number): number {
  const ps = points(path);
  let total = 0;
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i] as LatLng;
    const b = ps[(i + 1) % ps.length] as LatLng;
    const dLng = rad(wrapLng(b.lng() - a.lng()));
    // the triangle of this side and the north pole
    const t =
      Math.tan((Math.PI / 2 - rad(a.lat())) / 2) * Math.tan((Math.PI / 2 - rad(b.lat())) / 2);
    total += 2 * Math.atan2(t * Math.sin(dLng), 1 + t * Math.cos(dLng));
  }
  return total * radius * radius;
}

export const spherical = {
  computeDistanceBetween: (from: LatLngLike, to: LatLngLike, radius = EARTH_RADIUS): number =>
    angle(need(from), need(to)) * radius,

  computeLength(path: Path, radius = EARTH_RADIUS): number {
    const ps = points(path);
    let sum = 0;
    for (let i = 1; i < ps.length; i++) sum += angle(ps[i - 1] as LatLng, ps[i] as LatLng);
    return sum * radius;
  },

  computeHeading(from: LatLngLike, to: LatLngLike): number {
    const a = need(from);
    const b = need(to);
    const dLng = rad(b.lng() - a.lng());
    const la = rad(a.lat());
    const lb = rad(b.lat());
    const h = deg(
      Math.atan2(
        Math.sin(dLng) * Math.cos(lb),
        Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dLng),
      ),
    );
    return wrapLng(h);
  },

  computeOffset(
    from: LatLngLike,
    distance: number,
    heading: number,
    radius = EARTH_RADIUS,
  ): LatLng {
    const a = need(from);
    const d = distance / radius;
    const h = rad(heading);
    const la = rad(a.lat());
    const sin = Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(h);
    const dLng = Math.atan2(
      Math.sin(h) * Math.sin(d) * Math.cos(la),
      Math.cos(d) - Math.sin(la) * sin,
    );
    return new LatLng(deg(Math.asin(sin)), a.lng() + deg(dLng));
  },

  computeOffsetOrigin(
    to: LatLngLike,
    distance: number,
    heading: number,
    radius = EARTH_RADIUS,
  ): LatLng | null {
    const b = need(to);
    const h = rad(heading);
    const d = distance / radius;
    const n1 = Math.cos(d);
    const n2 = Math.sin(d) * Math.cos(h);
    const n3 = Math.sin(d) * Math.sin(h);
    const n4 = Math.sin(rad(b.lat()));
    // the origin's latitude solves a quadratic; no origin fits when it has no root
    const root = n2 * n2 * n1 * n1 + n1 ** 4 - n1 * n1 * n4 * n4;
    if (root < 0) return null;
    const lat = (sign: number) => {
      const s = (n2 * n4 + sign * Math.sqrt(root)) / (n1 * n1 + n2 * n2);
      return Math.atan2((n4 - n2 * s) / n1, s);
    };
    let from = lat(1);
    if (from < -Math.PI / 2 || from > Math.PI / 2) from = lat(-1);
    if (from < -Math.PI / 2 || from > Math.PI / 2) return null;
    const lng = rad(b.lng()) - Math.atan2(n3, n1 * Math.cos(from) - n2 * Math.sin(from));
    return new LatLng(deg(from), deg(lng));
  },

  interpolate(from: LatLngLike, to: LatLngLike, fraction: number): LatLng {
    const a = need(from);
    const b = need(to);
    const d = angle(a, b);
    const sin = Math.sin(d);
    if (sin < 1e-6) return new LatLng(a.lat(), a.lng());
    const p = Math.sin((1 - fraction) * d) / sin;
    const q = Math.sin(fraction * d) / sin;
    const [la, na, lb, nb] = [rad(a.lat()), rad(a.lng()), rad(b.lat()), rad(b.lng())];
    const x = p * Math.cos(la) * Math.cos(na) + q * Math.cos(lb) * Math.cos(nb);
    const y = p * Math.cos(la) * Math.sin(na) + q * Math.cos(lb) * Math.sin(nb);
    const z = p * Math.sin(la) + q * Math.sin(lb);
    return new LatLng(deg(Math.atan2(z, Math.hypot(x, y))), deg(Math.atan2(y, x)));
  },

  computeArea: (loop: Path, radius = EARTH_RADIUS): number => Math.abs(signedArea(loop, radius)),
  computeSignedArea: (loop: Path, radius = EARTH_RADIUS): number => signedArea(loop, radius),
};

/** Points of the great circle between `a` and `b`, without `a`: close enough for a drawn curve. */
export function greatCircle(a: LatLng, b: LatLng): LatLng[] {
  const steps = Math.max(1, Math.ceil(deg(angle(a, b)) / 1.5));
  return Array.from({ length: steps }, (_, i) =>
    i === steps - 1 ? b : spherical.interpolate(a, b, (i + 1) / steps),
  );
}
