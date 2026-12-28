import type { Bucket, Feature, Outline, Point } from "./maplibre-roofs.ts";
import { inside, type Sites, unit } from "./maplibre-sites.ts";
import { type Frame, frame, mesh, owns, pointAt, post, sourceEdge } from "./maplibre-structures.ts";

type Tile = Point & { z: number };

/** A large playing field that fills the opening in a single building.
 * Keep the original triangulation, including the hole. Slope its seats
 * towards the field by marking each vertex with its distance to the rim.
 * Always measure from the uncut ring, even on a tile with no field. */
export function stands(
  tile: Tile,
  feature: Feature,
  polygon: Point[][],
  whole: Outline | undefined,
  pitches: Outline[],
) {
  const { kind, height, min_height } = feature.properties;
  if (kind !== "building" || min_height || (height ?? 8) < 3) return;
  const [outside, hole] = whole?.rings ?? polygon;
  if (!outside || !hole || outside.length > 193 || hole.length < 5 || hole.length > 129) return;
  const factor = whole?.factor ?? 1,
    metres = unit(tile);
  const field = frame(hole.slice().reverse(), factor, metres);
  if (!field || field.width < 38 || field.width * field.length * field.fill < 2400) return;
  const arena = frame(outside, factor, metres);
  if (!arena || sourceEdge(arena, tile)) return;
  if (
    !pitches.some(({ ring, factor }) => {
      const p = frame(ring, factor, metres);
      return (
        p &&
        Math.max(
          Math.abs(p.west - field.west),
          Math.abs(p.north - field.north),
          Math.abs(p.east - field.east),
          Math.abs(p.south - field.south),
        ) *
          metres <
          0.08 * field.width &&
        Math.abs((p.fill * p.width * p.length) / (field.fill * field.width * field.length) - 1) <
          0.16
      );
    })
  )
    return;

  // The outermost corner on the widest side is at least this far from
  // the pitch. Make sure a narrow stand reaches its full mapped height.
  const depth =
    height == null
      ? 16
      : Math.max(
          field.west - arena.west,
          field.north - arena.north,
          arena.east - field.east,
          arena.south - field.south,
        ) * metres;
  if (depth <= 0) return;
  return (x: number, y: number) => {
    let d = Infinity;
    for (let i = 1; i < hole.length; i++) {
      const a = hole[i - 1] as Point,
        b = hole[i] as Point;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        px = x / factor - a.x,
        py = y / factor - a.y;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, (px - t * dx) ** 2 + (py - t * dy) ** 2);
    }
    return 6144 + Math.round(255 * Math.min(1, (Math.sqrt(d) * factor * metres) / depth));
  };
}

/** The map has many kinds of pitches but rarely a sport. Only draw the
 * markings if the complete rectangle has the right dimensions. A different
 * mapped sport or an irregular outline rules out the inference. */
export function pitch(
  bucket: Bucket,
  center: Point & { sampleCount: number },
  tile: Tile,
  polygon: Point[][],
  whole: Outline | undefined,
  sports: Sites["sports"],
) {
  const cut = polygon[0];
  const ring = whole?.ring ?? cut,
    factor = whole?.factor ?? 1;
  if (
    !ring ||
    !cut ||
    polygon.length !== 1 ||
    ring.length !== 5 ||
    (whole?.rings && whole.rings.length > 1)
  )
    return true;
  const f = frame(ring, factor, unit(tile));
  if (!f || f.fill < 0.963) return true;
  const { length, width, dx, dy, metres } = f;
  const sport = sports?.find((p) => inside(p, ring, factor))?.sport;
  const football =
    (!sport || sport === "soccer") &&
    length >= 89 &&
    length <= 115 &&
    width >= 58 &&
    width <= 77 &&
    length / width > 1.3 &&
    length / width < 1.88;
  const tennis =
    (!sport || sport === "tennis") &&
    ((length >= 22.9 && length <= 25 && width >= 10.3 && width <= 11.8) ||
      (length >= 35.5 && length <= 37.5 && width >= 17.5 && width <= 19.0));
  if (!football && !tennis) return true;
  // A cut at a source tile border could be the end of a much larger pitch.
  if (sourceEdge(f, tile) === "cut") return true;
  center.x = Math.max(-32768, Math.min(32767, Math.round(f.x)));
  center.y = Math.max(-32768, Math.min(32767, Math.round(f.y)));
  center.sampleCount = 1;
  const turf = mesh(bucket, cut.length - 1);
  const border = football ? 0.62 : 0.18;
  const along = Math.min(length / 2 - border, football ? Infinity : 11.885);
  const across = Math.min(width / 2 - border, football ? Infinity : 5.485);
  const sx = (football ? 52.5 : 11.885) / along;
  const sy = (football ? 34 : 5.485) / across;
  for (let i = 0; i < cut.length - 1; i++) {
    const p = cut[i] as Point;
    const u = ((p.x - f.x) * dx + (p.y - f.y) * dy) * metres;
    const v = ((p.y - f.y) * dx - (p.x - f.x) * dy) * metres;
    const id = turf.add(p.x, p.y, 0.074, tennis ? 14 : 13, 52, u * sx, v * sy);
    if (i > 1) turf.tri(id - i, id, id - 1);
  }
  if (tile.z >= 17) {
    if (tennis) net(bucket, f, 0, Math.min(width / 2, 6.385));
    else for (const sign of [-1, 1]) net(bucket, f, along * sign, 3.66);
  }
  return true;
}

/** The mesh is a screen-door pattern on two-sided panels. The centre of a
 * tennis net is lower than its posts. Each goal has a top and two returns. */
function net(bucket: Bucket, f: Frame, u: number, half: number) {
  const tennis = u === 0;
  if (!owns(pointAt(f, u, 0)) || half / f.metres > 22000) return;
  const m = mesh(bucket, 20);
  const panel = (
    a: number,
    b: number,
    c: number,
    d: number,
    height: number,
    end: number,
    kind: number,
  ) => {
    const l = pointAt(f, a, b),
      r = pointAt(f, c, d);
    const id = m.add(l.x, l.y, 0.08, kind, 52, b, 0.0);
    m.add(l.x, l.y, height + 0.08, kind, 52, b, 1);
    m.add(r.x, r.y, 0.08, kind, 52, d, 0);
    m.add(r.x, r.y, end + 0.08, kind, 52, d, 1);
    m.strip(id);
    m.tri(id, id + 1, id + 2);
    m.tri(id + 2, id + 1, id + 3);
  };
  if (tennis) {
    panel(0, -half, 0, 0, 1.07, 0.914, 16);
    panel(0, 0, 0, half, 0.914, 1.07, 16);
  } else {
    const back = u + Math.sign(u) * 1.62;
    panel(u, -half, u, half, 2.44, 2.44, 15);
    panel(back, -half, back, half, 1.96, 1.96, 18);
    for (const v of [-half, half]) panel(u, v, back, v, 2.44, 1.96, 18);
    const p = pointAt(f, u, -half),
      q = pointAt(f, u, half),
      r = pointAt(f, back, -half),
      s = pointAt(f, back, half);
    const id = m.add(p.x, p.y, 2.52, 18, 52, -half, 0);
    m.add(q.x, q.y, 2.52, 18, 52, half, 0);
    m.add(r.x, r.y, 2.04, 18, 52, -half, 1);
    m.add(s.x, s.y, 2.04, 18, 52, half, 1);
    m.strip(id);
    m.tri(id, id + 1, id + 2);
    m.tri(id + 2, id + 1, id + 3);
  }
}

/** Keep all the mapped turns, holes and branches of the deck. Mooring
 * posts only fit on narrow, nearly rectangular fingers of a marina. */
export function pier(bucket: Bucket, tile: Tile, cut: Point[], whole: Outline | undefined) {
  const f = frame(whole?.ring ?? cut, whole?.factor ?? 1, unit(tile));
  if (!f) return true;
  if (tile.z >= 17 && f.fill >= 0.83 && f.length > 8 && f.width > 1.3 && f.width < 8) {
    const count = Math.ceil(f.length / 9);
    for (let i = 0; i < count; i++) {
      const u = f.length * ((i + 0.5) / count - 0.5);
      for (const v of [-0.42 * f.width, 0.42 * f.width]) {
        const p = pointAt(f, u, v);
        if (owns(p) && inside(p, cut)) post(bucket, f, u, v, 0, 1.04, 0.135, true);
      }
    }
  }
  // Encode the grain direction in the unused edge distance, modulo 180°.
  return 8192 + (Math.round((Math.atan2(f.dy, f.dx) * 2048) / Math.PI) & 2047);
}
