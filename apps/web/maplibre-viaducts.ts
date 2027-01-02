import type { Outline, Point } from "./maplibre-roofs.ts";
import { inside, type Sites } from "./maplibre-sites.ts";
import type { Track } from "./maplibre-stations.ts";
import { type Frame, frame, pointAt } from "./maplibre-structures.ts";

type Deck = Frame & { height: number; outline?: Outline };
export type Viaducts = Map<object, Deck>;

// A rail bridge crossing a house is not an arcade. Require two distinct
// tracks inside the long axis of the building at each of three sections,
// with a mapped bridge on at least two of them. Reuse the platform grid.
function supportsTracks(f: Frame, shape: Outline, grid: Map<number, Track[]>) {
  const { dx, dy, length, width, metres } = f;
  let elevated = 0;
  for (const fraction of [0, -0.31, 0.31]) {
    const p = pointAt(f, length * fraction, 0);
    let min = Infinity,
      max = -Infinity,
      bridge = false;
    for (let offset = -width / 2; offset < width / 2 + 8; offset += 8) {
      const q = pointAt(f, length * fraction, offset);
      const tracks = grid.get(
        Math.floor((q.y * metres) / 16) * 128 + Math.floor((q.x * metres) / 16),
      );
      if (!tracks) continue;
      for (const t of tracks) {
        const dot = dx * t.dx + dy * t.dy;
        if (t.tunnel || Math.abs(dot) < 0.89) continue;
        const u = ((p.x - t.x) * dx + (p.y - t.y) * dy) / dot;
        if (u < 0 || u > t.length) continue;
        const x = t.x + u * t.dx,
          y = t.y + u * t.dy;
        const v = ((y - p.y) * dx - (x - p.x) * dy) * metres;
        if (Math.abs(v) > width / 2 || !inside({ x, y }, shape.ring, shape.factor)) continue;
        if (t.bridge) bridge = true;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
    if (max - min < 2.6) return false;
    if (bridge) elevated++;
  }
  return elevated >= 2;
}

export function viaducts(sites: Sites, metres: number, grid: Map<number, Track[]>) {
  if (!sites.supports) return;
  let spans: Viaducts | undefined;
  for (const s of sites.supports) {
    const f = frame(s.ring, s.factor, metres);
    if (
      !f ||
      f.length < 33 ||
      f.width < 6 ||
      f.width > 50 ||
      f.length < 2 * f.width ||
      f.fill < 0.46
    )
      continue;
    if (!supportsTracks(f, s, grid)) continue;
    spans ??= new Map();
    spans.set(s.properties, { ...f, outline: s, height: s.properties.height ?? 8 });
  }
  return spans;
}

// Platforms can start on the viaduct itself. Carry its level through
// the station on the adjoining tracks, including any breaks in the arches.
export function platformLevel(p: Frame, ring: Point[], factor: number, spans?: Viaducts) {
  if (spans)
    for (const f of spans.values()) {
      const o = f.outline;
      if (!o || Math.abs(f.dx * p.dx + f.dy * p.dy) < 0.9) continue;
      if (
        !ring.some((q) => inside({ x: q.x * factor, y: q.y * factor }, o.ring, o.factor)) &&
        !inside(f, ring, factor)
      )
        continue;
      spans.set(ring, { ...p, width: p.width + 9, height: f.height });
      return f.height;
    }
  return 1.25;
}

type Sample = Point & { lift?: number; deck?: number };

/** Sample over the arches, or over the elevation grid on a terrain map.
 * A single straight railway can span a valley between two surveyed points. */
export function raisedTrack(
  line: Sample[],
  spans: Viaducts | undefined,
  metres: number,
  spacing?: number,
) {
  const points: Sample[] = [];
  let raised = false;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as Sample,
      b = line[i] as Sample;
    const dx = b.x - a.x,
      dy = b.y - a.y,
      d = Math.hypot(dx, dy);
    if (!d) continue;
    const n = Math.ceil((d * metres) / (spacing ?? 9));
    for (let j = points.length ? 1 : 0; j <= n; j++) {
      const p: Sample =
        j === n ? { ...b } : j === 0 ? { ...a } : { x: a.x + (dx * j) / n, y: a.y + (dy * j) / n };
      if (spans)
        for (const f of spans.values()) {
          if (Math.abs(dx * f.dx + dy * f.dy) < 0.86 * d) continue;
          const x = p.x - f.x,
            y = p.y - f.y;
          if (Math.abs(y * f.dx - x * f.dy) * metres > f.width / 2 + 1.6) continue;
          const beyond = Math.abs(x * f.dx + y * f.dy) * metres - f.length / 2;
          // Keep the crossing level for up to 40 m from either abutment.
          if (beyond < 80) {
            p.deck = Math.max(p.deck ?? 0, (f.height + 0.05) * Math.min(1, (80 - beyond) / 40));
            raised = true;
          }
        }
      points.push(p);
    }
  }
  return { line: raised || spacing ? points : line, raised };
}
