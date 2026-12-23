/**
 * Areas of warnings kept compactly: a country's feed on a stormy day has thousands, and an
 * array per point (`Ring` in areas.ts) takes ten times the memory of two floats. A float's
 * precision is under a metre in Europe.
 */
export interface Shape {
  /** Polygons as flat lon/lat rings, the outer one first. */
  polygons: Float32Array[][];
  bbox: [number, number, number, number];
  points: number;
}

export function shapeOf(polygons: Float32Array[][]): Shape {
  const bbox: Shape["bbox"] = [Infinity, Infinity, -Infinity, -Infinity];
  let points = 0;
  for (const rings of polygons)
    for (const ring of rings) {
      points += ring.length / 2;
      for (let i = 0; i < ring.length; i += 2) {
        const x = ring[i] as number;
        const y = ring[i + 1] as number;
        bbox[0] = Math.min(bbox[0], x);
        bbox[1] = Math.min(bbox[1], y);
        bbox[2] = Math.max(bbox[2], x);
        bbox[3] = Math.max(bbox[3], y);
      }
    }
  return { polygons, bbox, points };
}

/** Whether a point is in one of the polygons and not in a hole of it (its box first). */
export function inShape([x, y]: [number, number], { polygons, bbox }: Shape): boolean {
  if (!(x >= bbox[0] && y >= bbox[1] && x <= bbox[2] && y <= bbox[3])) return false;
  return polygons.some((rings) => {
    let inside = false;
    for (const ring of rings)
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        const ax = ring[i] as number;
        const ay = ring[i + 1] as number;
        const bx = ring[j] as number;
        const by = ring[j + 1] as number;
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
    return inside;
  });
}

/** A ring with fewer points, none of them further than `tolerance` degrees off (Douglas-Peucker). */
export function simplifyRing(ring: ReadonlyArray<readonly number[]>, tolerance: number) {
  const x = (i: number) => ring[i]?.[0] as number;
  const y = (i: number) => ring[i]?.[1] as number;
  const keep = new Set([0, ring.length - 1]);
  const todo: Array<[number, number]> = [[0, ring.length - 1]];
  for (let span = todo.pop(); span; span = todo.pop()) {
    const [a, b] = span;
    const dx = x(b) - x(a);
    const dy = y(b) - y(a);
    const length2 = dx * dx + dy * dy;
    let far = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const t = length2 ? ((x(i) - x(a)) * dx + (y(i) - y(a)) * dy) / length2 : 0;
      const u = Math.max(0, Math.min(1, t));
      const off = Math.hypot(x(i) - x(a) - u * dx, y(i) - y(a) - u * dy);
      if (off > far) {
        far = off;
        at = i;
      }
    }
    if (at < 0) continue;
    keep.add(at);
    todo.push([a, at], [at, b]);
  }
  return Float32Array.from([...keep].sort((a, b) => a - b).flatMap((i) => [x(i), y(i)]));
}
