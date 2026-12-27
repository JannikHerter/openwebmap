import type { Bucket, Point } from "./maplibre-roofs.ts";

interface Front extends Point {
  index: number;
  r: number;
  angle: number;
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
  const rings = [
    [1, 0],
    [1, 19],
    [1.24, 20],
    [1, 21],
    [1.18, 24],
    [0.94, 26],
    [0.18, 28],
    [0, 31],
  ] as const;
  const segment = bucket.segments.prepareSegment(8 * rings.length * 2, vertices, triangles);
  for (let i = 0; i < 8; i++) {
    const a = front.angle + ((i - 0.5) * Math.PI) / 4,
      b = a + Math.PI / 4;
    const nx = Math.floor(-Math.cos((a + b) * 0.5) * 8192) * 2 + 1,
      ny = -Math.sin((a + b) * 0.5) * 16384;
    for (const [radius, rise] of rings) {
      const v = segment.vertexLength;
      // Negative normal.z encodes the lantern (512), stone/metal and face.
      const nz = -(512 + (rise <= 19 ? 16 + 1 : 24 + 2));
      const r = radius * front.r;
      vertices.emplaceBack(
        Math.round(front.x + r * Math.cos(b)),
        Math.round(front.y + r * Math.sin(b)),
        nx,
        ny,
        nz,
        rise << 10,
      );
      vertices.emplaceBack(
        Math.round(front.x + r * Math.cos(a)),
        Math.round(front.y + r * Math.sin(a)),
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
