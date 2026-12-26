import type { Xy } from "../map/projection.ts";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const inside = (p: Xy, b: Box) =>
  p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;

/**
 * Browsers draw with 32-bit numbers: zoomed in, a country's outline is millions of pixels wide and
 * comes out wrong, or not at all. So what lies far outside the map is cut off first.
 */
export function clipRing(ring: Xy[], box: Box): Xy[] {
  if (ring.every((p) => inside(p, box))) return ring;
  const sides: Array<[(p: Xy) => boolean, (a: Xy, b: Xy) => Xy]> = [
    [(p) => p.x >= box.left, (a, b) => atX(a, b, box.left)],
    [(p) => p.x <= box.right, (a, b) => atX(a, b, box.right)],
    [(p) => p.y >= box.top, (a, b) => atY(a, b, box.top)],
    [(p) => p.y <= box.bottom, (a, b) => atY(a, b, box.bottom)],
  ];
  let points = ring;
  for (const [keep, cut] of sides) {
    const out: Xy[] = [];
    points.forEach((p, i) => {
      const q = points[(i + points.length - 1) % points.length] as Xy;
      if (keep(p)) {
        if (!keep(q)) out.push(cut(q, p));
        out.push(p);
      } else if (keep(q)) out.push(cut(q, p));
    });
    points = out;
    if (!points.length) break;
  }
  return points;
}

/** The parts of a line inside the box. */
export function clipLine(line: Xy[], box: Box): Xy[][] {
  if (line.every((p) => inside(p, box))) return [line];
  const parts: Xy[][] = [];
  let part: Xy[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as Xy;
    const b = line[i] as Xy;
    const cut = clipSegment(a, b, box);
    if (!cut) {
      if (part.length) parts.push(part);
      part = [];
      continue;
    }
    if (!part.length || cut[0] !== a) {
      if (part.length) parts.push(part);
      part = [cut[0]];
    }
    part.push(cut[1]);
    if (cut[1] !== b) {
      parts.push(part);
      part = [];
    }
  }
  if (part.length) parts.push(part);
  return parts;
}

/** Liang–Barsky. An end that is inside comes back as the same object. */
function clipSegment(a: Xy, b: Xy, box: Box): [Xy, Xy] | undefined {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let from = 0;
  let to = 1;
  for (const [p, q] of [
    [-dx, a.x - box.left],
    [dx, box.right - a.x],
    [-dy, a.y - box.top],
    [dy, box.bottom - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return undefined;
      continue;
    }
    const t = q / p;
    if (p < 0) from = Math.max(from, t);
    else to = Math.min(to, t);
    if (from > to) return undefined;
  }
  const at = (t: number) => ({ x: a.x + t * dx, y: a.y + t * dy });
  return [from === 0 ? a : at(from), to === 1 ? b : at(to)];
}

const atX = (a: Xy, b: Xy, x: number): Xy => ({
  x,
  y: a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x),
});
const atY = (a: Xy, b: Xy, y: number): Xy => ({
  x: a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y),
  y,
});
