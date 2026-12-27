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
        { x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t), rise: 31 },
        0,
      );
    }
  }
  if (peaks !== 2) return;

  // Clip ears in winding order. Stop if every corner is reflex or contains
  // another vertex. In particular never fill across the outside of an L.
  const cross = (a: Point, b: Point, c: Point) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const faces: number[][] = [];
  for (const side of sides) {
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
    if (!triangles.length) return;
    faces.push(triangles);
  }
  return { edge, sides, faces };
}
