import type { Point } from "./maplibre-roofs.ts";

interface Level extends Point {
  rise: number;
}

/**
 * Split a house with a porch or a setback along its ridge. Each side is a single
 * plane, so a corner sheltered under the roof needs a taller wall. Keep the two
 * eaves level, including where the gable meets the side wall of a recess.
 * Return nothing for a forked ridge or if a face can't be triangulated safely.
 * This runs in the tile worker, on small, simple rings only.
 */
export function gable(ring: Point[], axisX: number, axisY: number, bottom: number, top: number) {
  const centre = (bottom + top) / 2;
  const half = (top - bottom) / 2;
  const sides: [Level[], Level[]] = [[], []];
  const edge: Level[] = [];
  let peaks = 0;
  const add = (p: Level, v: number) => {
    edge.push(p);
    if (v <= 0) sides[0].push(p);
    if (v >= 0) sides[1].push(p);
    if (v === 0) peaks++;
  };
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    const u = a.x * axisX + a.y * axisY - centre;
    const v = b.x * axisX + b.y * axisY - centre;
    add({ x: a.x, y: a.y, rise: Math.round(31 * (1 - Math.abs(u) / half)) }, u);
    if (u * v < 0) {
      const t = u / (u - v);
      add(
        { x: a.x + Math.round((b.x - a.x) * t), y: a.y + Math.round((b.y - a.y) * t), rise: 31 },
        0,
      );
    }
  }
  if (peaks !== 2) return;

  const first = triangulate(sides[0]),
    second = triangulate(sides[1]);
  if (!first || !second) return;
  return { edge, sides, faces: [first, second], slopes: [1, -1] };
}

/** Look for a nave with substantial, opposing transepts. In coordinates
 * normalised by the half-widths of the two arms, the roof is the higher
 * of the two gables. Its four valleys run along the diagonals. */
export function crossing(ring: Point[], x: number, y: number, bottom: number, top: number) {
  const centre = (bottom + top) / 2;
  const points = ring.map((p) => ({ u: p.x * y - p.y * x, v: p.x * x + p.y * y - centre }));
  const wings = [
    points.filter((p) => p.v < -0.38 * (top - bottom)),
    points.filter((p) => p.v > 0.38 * (top - bottom)),
  ];
  if (wings.some((a) => a.length < 2)) return;
  const starts = wings.map((a) => Math.min(...a.map((p) => p.u)));
  const ends = wings.map((a) => Math.max(...a.map((p) => p.u)));
  const left = Math.min(...starts),
    right = Math.max(...ends);
  const width = (right - left) / 2,
    middle = (right + left) / 2;
  if (width <= 0 || Math.min(...ends) - Math.max(...starts) < width) return;
  let half = 0,
    length = 0;
  for (const p of points) {
    p.u -= middle;
    length = Math.max(length, Math.abs(p.u));
    if (Math.abs(p.u) > width) half = Math.max(half, Math.abs(p.v));
  }
  if (length < 2 * width || half < 0.18 * (top - bottom) || half > 0.36 * (top - bottom)) return;
  const factor = 1 / (x * x + y * y);
  const peak = {
    x: Math.round((centre * x + middle * y) * factor),
    y: Math.round((centre * y - middle * x) * factor),
    rise: 31,
  };
  const edge: Level[] = [],
    directions: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as (typeof points)[number],
      b = points[i] as typeof a;
    const u = a.u / width,
      v = a.v / half,
      s = b.u / width,
      t = b.v / half;
    const cuts = [0, 1];
    const split = (p: number, q: number) => {
      if (p * q < 0) cuts.push(p / (p - q));
    };
    split(u, s);
    split(v, t);
    split(u - v, s - t);
    split(u + v, s + t);
    cuts.sort((p, q) => p - q);
    const from = ring[i - 1] as Point,
      to = ring[i] as Point;
    for (let j = 1; j < cuts.length; j++) {
      const start = cuts[j - 1] as number;
      const mid = (start + (cuts[j] as number)) / 2;
      const du = u + mid * (s - u),
        dv = v + mid * (t - v);
      directions.push(Math.abs(du) < Math.abs(dv) ? (du < 0 ? 2 : -2) : dv < 0 ? 1 : -1);
      const drop = Math.min(Math.abs(u + start * (s - u)), Math.abs(v + start * (t - v)));
      // A diagonal shoulder can leave both arms between two valid corners.
      const rise = Math.round(31 * (1 - drop));
      if (rise < 0) return;
      edge.push({
        x: from.x + Math.round((to.x - from.x) * start),
        y: from.y + Math.round((to.y - from.y) * start),
        rise,
      });
    }
  }
  // Each ridge and valley should leave the outline exactly once. Reject
  // a fork or a crossing outside the building, even on a concave plan.
  const n = edge.length;
  const cuts = directions.flatMap((d, i) => (d === directions[(i + n - 1) % n] ? [] : [i]));
  if (cuts.length !== 8 || edge.length > ring.length + 7) return;
  const sides: Level[][] = [],
    faces: number[][] = [],
    slopes: number[] = [];
  for (const i of cuts) {
    const slope = directions[i] as number;
    const side = [peak, edge[i] as Level];
    let j = i;
    do {
      j = (j + 1) % n;
      side.push(edge[j] as Level);
    } while (directions[j] === slope);
    if (cross(peak, side[1] as Level, side[side.length - 1] as Level) <= 0) return;
    const indices = triangulate(side);
    if (!indices) return;
    sides.push(side);
    faces.push(indices);
    slopes.push(slope);
  }
  return { edge, sides, faces, slopes };
}

const cross = (a: Point, b: Point, c: Point) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

// Clip ears in winding order. Stop if every corner is reflex or contains
// another vertex. In particular never fill across the outside of an L.
function triangulate(side: Point[]) {
  const remaining = side.map((_, i) => i);
  const triangles: number[] = [];
  let i = 0,
    skipped = 0;
  while (remaining.length >= 3) {
    const n = remaining.length;
    const ia = remaining[(i + n - 1) % n] as number;
    const ib = remaining[i % n] as number;
    const ic = remaining[(i + 1) % n] as number;
    const a = side[ia] as Point,
      b = side[ib] as Point,
      c = side[ic] as Point;
    const area = cross(a, b, c);
    if (
      area >= 0 &&
      (!area ||
        !remaining.some((k) => {
          if (k === ia || k === ib || k === ic) return false;
          const p = side[k] as Point;
          return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
        }))
    ) {
      if (area) triangles.push(ic, ib, ia);
      remaining.splice(i % n, 1);
      skipped = 0;
    } else {
      if (++skipped === n) return;
      i++;
    }
  }
  return triangles.length ? triangles : undefined;
}

/** A shallow hipped roof around a recessed top. Follow long street and
 * courtyard wings without extending a ridge across the street between them.
 * Keep a short return from folding over itself at a projecting bay. */
export function setback(ring: Point[], depth: number) {
  const count = ring.length - 1;
  const edges: (Point & { length: number })[] = [];
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!length) return;
    edges.push({ x: dx / length, y: dy / length, length });
  }
  const cap: Point[] = [];
  for (let i = 0; i < count; i++) {
    const a = edges[(i + count - 1) % count] as (typeof edges)[number],
      b = edges[i] as (typeof edges)[number];
    const p = ring[i] as Point;
    const dot = a.x * b.x + a.y * b.y,
      turn = a.x * b.y - a.y * b.x;
    if (dot < -0.66) return;
    const scale = Math.min(
      depth / (1 + dot),
      (0.42 * Math.min(a.length, b.length)) / Math.max(0.001, turn),
    );
    cap.push({
      x: Math.round(p.x - (a.y + b.y) * scale),
      y: Math.round(p.y + (a.x + b.x) * scale),
    });
  }
  // Both triangles of every pitch must face upwards. A short, slanted
  // return can fold even when the top on its own still triangulates.
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    const c = cap[i] as Point,
      d = cap[(i + 1) % count] as Point;
    if (cross(a, b, c) <= 0 || cross(c, d, b) >= 0) return;
  }
  // Triangulate once. A triangle that changes its winding when inset means
  // a narrow neck has collapsed. Leave that footprint to the normal fill.
  const faces = triangulate(cap);
  if (!faces) return;
  for (let j = 0; j < faces.length; j += 3) {
    const a = ring[faces[j] as number] as Point,
      b = ring[faces[j + 1] as number] as Point,
      c = ring[faces[j + 2] as number] as Point;
    if (cross(a, b, c) > 0) return;
  }
  return { cap, faces };
}
