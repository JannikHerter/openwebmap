import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import type { kilometres } from "../lib/format.ts";
import { type LngLat, lineLength } from "../lib/geo.ts";
import { locale } from "../lib/i18n.ts";

/** What is measured: a line, or with `closed` the outline it makes (Android: core/geo/Outline.kt). */
export interface Shape {
  points: LngLat[];
  closed: boolean;
}

export interface History {
  now: Shape;
  past: Shape[];
  undone: Shape[];
}

export const change = ({ now, past }: History, next: Shape): History => ({
  now: next,
  past: [...past, now],
  undone: [],
});

export function undo(h: History): History {
  const now = h.past.at(-1);
  return now ? { now, past: h.past.slice(0, -1), undone: [...h.undone, h.now] } : h;
}

export function redo(h: History): History {
  const now = h.undone.at(-1);
  return now ? { now, past: [...h.past, h.now], undone: h.undone.slice(0, -1) } : h;
}

/** Without point `i`. The last one stays, and two points are a line again. */
export function without({ points, closed }: Shape, i: number): Shape {
  const left = points.length > 1 ? points.toSpliced(i, 1) : points;
  return { points: left, closed: closed && left.length > 2 };
}

const rad = Math.PI / 180;
const northing = (lat: number) => Math.asinh(Math.tan(lat * rad));

/**
 * The points with their longitudes counted on across the date line: each piece goes the short
 * way round, as its length does (179° and -179° are 2° apart, not 358°).
 */
export function unwrap(points: LngLat[]): LngLat[] {
  let last = points[0]?.[0] ?? 0;
  return points.map(([lon, lat]) => {
    last = lon - 360 * Math.round((lon - last) / 360);
    return [last, lat];
  });
}

/** The line as it is drawn: a closed one comes back to its start. */
export function drawn({ points, closed }: Shape): LngLat[] {
  const line = unwrap(points);
  return closed ? [...line, line[0] as LngLat] : line;
}

/** The middle of a piece as the map draws it. */
export const middle = (a: LngLat, b: LngLat): LngLat => [
  (a[0] + b[0]) / 2,
  Math.atan(Math.sinh((northing(a[1]) + northing(b[1])) / 2)) / rad,
];

export const lengthM = (shape: Shape): number => lineLength(drawn(shape));

/** Which side of the line through a and b the point c is on: -1, 0 or 1. */
const side = (a: LngLat, b: LngLat, c: LngLat) =>
  Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));

/** Whether two pieces share a point, their ends included. */
function meet(a: LngLat, b: LngLat, c: LngLat, d: LngLat): boolean {
  const apart = (axis: 0 | 1) =>
    Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
    Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis]);
  return (
    !apart(0) &&
    !apart(1) &&
    side(a, b, c) * side(a, b, d) <= 0 &&
    side(c, d, a) * side(c, d, b) <= 0
  );
}

/**
 * The area inside the outline as the map draws it, in square metres. Undefined if the outline
 * crosses or touches itself: parts would count twice or cancel out.
 *
 * On the sphere the distances are measured on (so 20 m by 30 m read 600 m²; the real earth is
 * up to 1 % off that): the strip between a piece and the equator is the integral of sin(lat)
 * over the longitude. On the map a piece is straight, and there sin(lat) = tanh(northing).
 * Simpson's rule is enough: 0.02 % off for pieces of 2000 km.
 */
export function areaM2(points: LngLat[]): number | undefined {
  const ring = unwrap(points)
    .map(([lon, lat]): LngLat => [lon * rad, northing(lat)])
    // the same spot tapped twice isn't a piece
    .filter((p, i, all) => {
      const next = all[(i + 1) % all.length] as LngLat;
      return p[0] !== next[0] || p[1] !== next[1];
    });
  const from = Math.tanh(ring[0]?.[1] ?? 0);
  let sum = 0;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length] as LngLat;
    // the pieces next to it share an end with it
    for (let j = i + 2; j < ring.length - (i ? 0 : 1); j++)
      if (meet(a, b, ring[j] as LngLat, ring[(j + 1) % ring.length] as LngLat)) return undefined;
    // counted from the first point, not the equator: that keeps a garden's digits
    const strip = (Math.tanh(a[1]) + 4 * Math.tanh((a[1] + b[1]) / 2) + Math.tanh(b[1])) / 6 - from;
    sum += (b[0] - a[0]) * strip;
  }
  return Math.abs(sum) * EARTH_RADIUS_M ** 2;
}

/** "812 m²", "3.25 ha", "1,204 km²"; with miles ft², acres and square miles (Android: Wording.kt). */
export function formatArea(m2: number, units: typeof kilometres): string {
  const miles = units.units === "miles";
  const field = miles ? 4046.8564224 : 10_000;
  const large = (units.kmPerUnit * 1000) ** 2;
  const number = (value: number, unit?: string) =>
    new Intl.NumberFormat(locale, {
      maximumFractionDigits: value < 100 ? 2 : 0,
      ...(unit && { style: "unit", unit }),
    }).format(value);
  // (feet by feet: the second division is formatShortDistance's)
  if (m2 < field) return `${units.formatShortDistance(miles ? m2 / 0.3048 : Math.round(m2))}²`;
  if (m2 < large) return number(m2 / field, miles ? "acre" : "hectare");
  return `${number(m2 / large)} ${units.symbol}²`;
}
