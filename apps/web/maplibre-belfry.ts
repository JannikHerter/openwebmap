import type { Bucket, Point } from "./maplibre-roofs.ts";

interface Front extends Point {
  index: number;
  r: number;
  angle: number;
  corners?: Point[];
  nave?: Point[];
}

/** A square projection centred at the end of a longer nave. Require a
 * return at both shoulders, no other wall in front and only one such end.
 * A side chapel, a shallow porch or a transept isn't enough. */
export function towerFront(ring: Point[], width: number, length: number, metres: number) {
  const count = ring.length - 1;
  if (count < 8 || length < 1.4 * width) return;
  const point = (i: number) => ring[(i + count) % count] as Point;
  let front: Front | undefined;
  for (let i = 0; i < count; i++) {
    const a = point(i),
      b = point(i + 1);
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const side = Math.hypot(dx, dy),
      span = side * metres;
    if (span < 4.5 || span > 15 || side < width * 0.26 || side > width * 0.7) continue;
    // Measure relative to this wall, with one unit equal to its length.
    const u = (p: Point) => ((p.x - a.x) * dx + (p.y - a.y) * dy) / (side * side);
    const v = (p: Point) => ((p.y - a.y) * dx - (p.x - a.x) * dy) / (side * side);
    const left = point(i - 1),
      right = point(i + 2);
    if (
      Math.abs(u(left)) > 0.08 ||
      Math.abs(1 - u(right)) > 0.08 ||
      Math.abs(1 - v(left)) > 0.2 ||
      Math.abs(1 - v(right)) > 0.2 ||
      Math.abs(v(left) - v(right)) > 0.1
    )
      continue;
    const l = point(i - 2),
      r = point(i + 3);
    if (
      u(l) > -0.13 ||
      u(r) < 1.13 ||
      Math.abs(u(l) + u(r) - 1) > 0.2 ||
      Math.abs(v(l) - v(left)) > 0.09 ||
      Math.abs(v(r) - v(right)) > 0.09
    )
      continue;
    let lo = 0,
      hi = 1,
      end = 0,
      depth = 0;
    for (const p of ring) {
      lo = Math.min(lo, u(p));
      hi = Math.max(hi, u(p));
      end = Math.min(end, v(p));
      depth = Math.max(depth, v(p));
    }
    if (end < -0.01 || depth * side < 0.94 * length || Math.abs(hi + lo - 1) > 0.38) continue;
    if (front) return;
    // Close the nave across the shoulders. Otherwise a second little
    // gable sticks out through the front face of the tower.
    const nave = ring.slice(0, -1).filter((p) => p !== a && p !== b);
    nave.push(nave[0] as Point);
    front = {
      index: i,
      x: (a.x + b.x + left.x + right.x) * 0.25,
      y: (a.y + b.y + left.y + right.y) * 0.25,
      r: 0,
      angle: Math.atan2(dy, dx),
      corners: [b, right, left, a],
      nave,
    };
  }
  return front;
}

/** In a compact chapel with a polygonal apse, only the entrance end spans
 * the full width of the nave. Look for its two straight side walls. A plain
 * rectangle, a transept, or two possible ends give no such evidence. */
export function chapelFront(ring: Point[], width: number, length: number) {
  const count = ring.length - 1;
  if (count < 6 || count > 14 || length < width * 1.25 || length > width * 3) return;
  let front: Front | undefined;
  for (let i = 0; i < count; i++) {
    const a = ring[i] as Point,
      b = ring[i + 1] as Point;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const span = Math.hypot(dx, dy);
    if (Math.abs(span - width) > width * 0.075) continue;
    const prev = ring[(i + count - 1) % count] as Point,
      next = ring[(i + 2) % count] as Point;
    // Both side walls must be almost perpendicular and reach the chancel.
    const side = (x: number, y: number) =>
      dx * y - dy * x > 0.55 * span * length && Math.abs(dx * x + dy * y) < 0.09 * span * length;
    if (!side(prev.x - a.x, prev.y - a.y) || !side(next.x - b.x, next.y - b.y)) continue;
    if (front) return;
    const r = width * 0.113;
    front = {
      index: i,
      x: (a.x + b.x) / 2 - (1.28 * r * dy) / span,
      y: (a.y + b.y) / 2 + (1.28 * r * dx) / span,
      r,
      angle: Math.atan2(dy, dx),
    };
  }
  return front;
}

/** Small roof lantern. The rings give its radius and its height between
 * the roof panels and the finial, in the same 31 steps as a gable. */
export function belfry(bucket: Bucket, front: Front) {
  const { layoutVertexArray: vertices, indexArray: triangles } = bucket;
  const rings = front.corners
    ? ([
        [1, 0],
        [1, 19],
        [1.08, 20],
        [0.65, 23],
        [0.5, 26],
        [0, 31],
      ] as const)
    : ([
        [1, 0],
        [1, 19],
        [1.24, 20],
        [1, 21],
        [1.18, 24],
        [0.94, 26],
        [0.18, 28],
        [0, 31],
      ] as const);
  const sides = front.corners ? 4 : 8;
  const segment = bucket.segments.prepareSegment(sides * rings.length * 2, vertices, triangles);
  for (let i = 0; i < sides; i++) {
    const a = front.angle + ((i - 0.5) * 2 * Math.PI) / sides,
      b = a + (2 * Math.PI) / sides;
    const nx = Math.floor(-Math.cos((a + b) * 0.5) * 8192) * 2 + 1,
      ny = -Math.sin((a + b) * 0.5) * 16384;
    const from = front.corners?.[i],
      to = front.corners?.[(i + 1) % sides];
    const ax = from ? from.x - front.x : front.r * Math.cos(a),
      ay = from ? from.y - front.y : front.r * Math.sin(a),
      bx = to ? to.x - front.x : front.r * Math.cos(b),
      by = to ? to.y - front.y : front.r * Math.sin(b);
    for (const [radius, rise] of rings) {
      const v = segment.vertexLength;
      // Negative normal.z encodes the lantern (512), stone/metal and face.
      const nz = -(512 + (front.corners ? 128 : 0) + (rise <= 19 ? 16 + 1 : 24 + 2));
      vertices.emplaceBack(
        Math.round(front.x + radius * bx),
        Math.round(front.y + radius * by),
        nx,
        ny,
        nz,
        rise << 10,
      );
      vertices.emplaceBack(
        Math.round(front.x + radius * ax),
        Math.round(front.y + radius * ay),
        nx,
        ny,
        nz,
        (rise << 10) + 1,
      );
      if (rise) {
        triangles.emplaceBack(v - 2, v - 1, v);
        segment.primitiveLength++;
        if (radius) {
          triangles.emplaceBack(v, v - 1, v + 1);
          segment.primitiveLength++;
        }
      }
      segment.vertexLength += 2;
    }
  }
}
