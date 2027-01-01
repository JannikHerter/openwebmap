import type { Bucket, Outline, Point } from "./maplibre-roofs.ts";
import { inside } from "./maplibre-sites.ts";
import { cutEdge, type Frame, mesh, owns, pointAt, post, section } from "./maplibre-structures.ts";

type Tile = Point & { z: number };

export function stairwell(bucket: Bucket, f: Frame, up: number, base: number, top: number) {
  // One inclined glazed volume from platform level to the bridge landing.
  const m = mesh(bucket, 20);
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u = 0, v = 0]) => {
    const point = pointAt(f, (f.length * u) / 2, (f.width * v) / 2);
    const level = u === up ? base : 0.76;
    const id = m.add(
      point.x,
      point.y,
      level + top - base,
      11,
      48,
      (u * f.length) / 2,
      (v * f.width) / 2,
    );
    return { ...point, level, id };
  });
  const first = corners[0] as (typeof corners)[number];
  m.tri(first.id, first.id + 2, first.id + 1);
  m.tri(first.id, first.id + 3, first.id + 2);
  for (let i = 0; i < 4; i++) {
    const a = corners[i] as typeof first,
      b = corners[(i + 1) % 4] as typeof first;
    const bays = i % 2 ? 1 : Math.round(f.length / 3);
    const id = m.add(b.x, b.y, b.level, 9, 37, bays, 1);
    m.add(b.x, b.y, b.level + top - base, 9, 51, bays, 0);
    m.add(a.x, a.y, a.level, 9, 37, 0, 1);
    m.add(a.x, a.y, a.level + top - base, 9, 51, 0, 0);
    m.strip(id);
  }
}

/** One continuous vault over the real perimeter, including tapered ends.
 * Intersect the clipped polygon with strips along the ridge. Between two
 * successive corner positions the edges cannot cross, so each inside span
 * is one quad. Keep projected coordinates local, even on a z21 tile. */
export function cover(
  bucket: Bucket,
  tile: Tile,
  f: Frame,
  ring: Point[],
  height: number,
  base: number,
  form: "hall" | "pavilion" | "shelter",
  curve?: Outline,
) {
  const hall = form === "hall";
  const pavilion = form === "pavilion";
  const viaduct = form === "shelter" && base > 1.25;
  const { dx, dy, x, y, width, length, metres } = f;
  const drop = hall
    ? Math.min((height - base) * 0.51, width * 0.23)
    : pavilion
      ? Math.min(3.9, height * 0.254, width * 0.205)
      : Math.min(0.38, width * 0.044);
  const storeys = Math.max(1, Math.round((height - drop) / 3.75));
  const rise = (v: number) => {
    const fraction = Math.min(1, Math.abs((2 * v) / width));
    return height - drop * (hall ? fraction * fraction : fraction);
  };
  const coords = (u: number, v: number) => pointAt(f, u, v);
  const line = ring.map((p) => ({
    u: ((p.x - x) * dx + (p.y - y) * dy) * metres,
    v: ((p.y - y) * dx - (p.x - x) * dy) * metres,
  }));
  const cuts = new Set(line.map((p) => p.v));
  const slices = hall ? (tile.z >= 18 ? 14 : 8) : 2;
  for (let i = 1; i < slices; i++) cuts.add(width * (i / slices - 0.5));
  const levels = Array.from(cuts).sort((a, b) => a - b);
  const edges = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as (typeof line)[number],
      b = line[i] as (typeof line)[number];
    if (a.v !== b.v)
      edges.push({
        u: a.u,
        v: a.v,
        min: Math.min(a.v, b.v),
        max: Math.max(a.v, b.v),
        slope: (b.u - a.u) / (b.v - a.v),
      });
  }
  for (let i = 1; i < levels.length; i++) {
    const lo = levels[i - 1] as number,
      hi = levels[i] as number;
    if (hi - lo < 0.001) continue;
    const spans = [];
    for (const e of edges) {
      if (e.min >= hi || e.max <= lo) continue;
      spans.push({ a: e.u + (lo - e.v) * e.slope, b: e.u + (hi - e.v) * e.slope });
    }
    spans.sort((p, q) => p.a + p.b - q.a - q.b);
    for (let j = 1; j < spans.length; j += 2) {
      const left = spans[j - 1] as (typeof spans)[number],
        right = spans[j] as (typeof spans)[number];
      const surface = mesh(bucket, 4, viaduct);
      const add = (u: number, v: number) => {
        const p = coords(u, v);
        const light = hall
          ? Math.round(54 - 11 * ((v / width) * 2) ** 2 - (14 * dy * v) / width)
          : 51 + (v < 0 ? -4 : 4);
        return surface.add(p.x, p.y, rise(v), pavilion ? 29 : hall ? 5 : 4, light, u, v);
      };
      const start = add(left.a, lo);
      add(right.a, lo);
      add(left.b, hi);
      add(right.b, hi);
      surface.strip(start);
    }
  }
  // An edge produced by clipping mustn't put a wall across the tracks.
  for (let i = 1; i < line.length; i++) {
    const p = ring[i - 1] as Point,
      q = ring[i] as Point;
    if (cutEdge(p, q)) continue;
    const a = line[i - 1] as (typeof line)[number],
      b = line[i] as (typeof line)[number];
    const span = b.v - a.v;
    const across = Math.abs(span) > Math.abs(a.u - b.u);
    const end = hall && across;
    const side = mesh(bucket, (slices + 2) * 2, viaduct);
    const shade = pavilion
      ? Math.round(44 - (12 * (q.y - p.y)) / Math.max(1, Math.hypot(q.x - p.x, q.y - p.y)))
      : 0;
    const emit = (u: number, v: number) => {
      const p = coords(u, v);
      const top = rise(v),
        lower = end ? height - drop - 0.42 : top - (hall ? 0.83 : 0.41);
      if (pavilion) {
        const axis = across ? v : u;
        const id = side.add(p.x, p.y, base, 29 + storeys, shade - 11, axis / 3.75);
        side.add(
          p.x,
          p.y,
          top,
          29 + storeys,
          shade,
          axis / 3.75,
          (top * storeys) / (height - drop),
        );
        return id;
      }
      const id = side.add(p.x, p.y, lower, end ? 6 : 7, 39, end ? v : u, 0);
      side.add(p.x, p.y, top, end ? 6 : 7, 54, end ? v : u, top - lower);
      return id;
    };
    emit(b.u, b.v);
    for (let j = 1; j < slices; j++) {
      const v = width * (j / slices - 0.5) * (span > 0 ? -1 : 1);
      const t = (v - a.v) / span;
      if (t > 0 && t < 1) side.strip(emit(a.u + (b.u - a.u) * t, v) - 2);
    }
    side.strip(emit(a.u, a.v) - 2);
  }
  if (pavilion) return;
  // Put the supports at the same chainage in every child. Test each
  // against the clipped outline so there's none in an open cut-out.
  const posts = Math.max(2, Math.ceil(length / (hall ? 10 : 8)));
  for (let j = 0; j < posts; j++) {
    const u = ((j + 0.5) / posts - 0.5) * length;
    const span = curve && section(f, curve.ring, curve.factor, u);
    if (span && span.crossings !== 2) continue;
    const centre = span ? (span.min + span.max) * 0.5 : 0;
    for (const v of hall ? [-width * 0.485, width * 0.485] : [centre]) {
      const p = coords(u, v);
      if (!owns(p) || !inside(p, ring)) continue;
      const top = rise(v);
      post(bucket, f, u, v, base, top, hall ? 0.42 : 0.155, false, viaduct);
      if (!hall && tile.z >= 17) {
        const truss = mesh(bucket, 4, viaduct);
        const breadth = span ? span.max - span.min : width;
        const w = breadth * 0.38;
        const start = truss.add(p.x, p.y, top - Math.min(1.45, breadth * 0.21), 8, 34);
        const e = coords(u, v - w),
          g = coords(u, v + w);
        truss.add(e.x, e.y, rise(v - w) - 0.16, 8, 46);
        truss.add(g.x, g.y, rise(v + w) - 0.16, 8, 46);
        truss.tri(start, start + 1, start + 2);
        truss.tri(start, start + 2, start + 1);
      }
    }
  }
}

/** One-storey food stalls with a shallow metal cap, timber ends and
 * serving hatches on the long sides. Only use intact four-sided outlines. */
export function kiosk(bucket: Bucket, ring: Point[], factor: number, f: Frame, h: number) {
  const m = mesh(bucket, 52);
  const corners = ring.map((p) => ({ x: p.x * factor, y: p.y * factor }));
  let roof = 0;
  for (let i = 0; i < 4; i++) {
    const p = corners[i] as Point;
    roof = m.add(p.x, p.y, h, 11, 45, p.x * f.metres, p.y * f.metres);
  }
  m.tri(roof - 3, roof - 1, roof - 2);
  m.tri(roof - 3, roof, roof - 1);
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1] as Point,
      b = corners[i] as Point;
    const x = b.x - a.x,
      y = b.y - a.y,
      len = Math.sqrt(x * x + y * y);
    if (!len) continue;
    const front = Math.abs(x * f.dx + y * f.dy) > 0.84 * len;
    const shade = Math.round(44 - (12 * y) / len);
    const kind = front ? 10 : 12;
    const first = m.add(b.x, b.y, 0, kind, shade - 9, 1, 1);
    m.add(b.x, b.y, h, kind, shade, 1, 0);
    m.add(a.x, a.y, 0, kind, shade - 9, 0, 1);
    m.add(a.x, a.y, h, kind, shade, 0, 0);
    m.strip(first);
    if (!front) continue;
    for (const level of [0.36, 0.81]) {
      const w = (level < 0.5 ? 0.24 : 0.5) / (len * f.metres);
      const start = m.add(a.x + 0.11 * x, a.y + 0.11 * y, h * level, 8, 56);
      m.add(b.x - 0.11 * x, b.y - 0.11 * y, h * level, 8, 56);
      m.add(a.x + 0.11 * x + y * w, a.y + 0.11 * y - x * w, h * level - 0.045, 8, 56);
      m.add(b.x - 0.11 * x + y * w, b.y - 0.11 * y - x * w, h * level - 0.045, 8, 56);
      m.tri(start, start + 1, start + 2);
      m.tri(start + 2, start + 1, start + 3);
    }
  }
}
