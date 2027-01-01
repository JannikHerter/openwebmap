import type { Point } from "./maplibre-roofs.ts";
import type { Paths } from "./maplibre-woods.ts";

// Half widths in metres. The draped surface and the 3D railings must meet.
export const BRIDGE = { path: 1.35, minor: 2.9, major: 4.6, link: 0.6 };

export function halfWidth(road: { kind?: string; is_link?: boolean }) {
  const width =
    road.kind === "path" ? BRIDGE.path : road.kind === "minor_road" ? BRIDGE.minor : BRIDGE.major;
  return width * (road.is_link ? BRIDGE.link : 1);
}

interface Span extends Point {
  nx: number;
  ny: number;
  length: number;
  width: number;
}

// Only inspect the clipped lines on tiles that actually need railings.
// In a dense interchange keep the individual guards and bound the work.
export function spans(roads: NonNullable<Paths["roads"]>, metres: number) {
  const spans: Span[] = [];
  const scale = 8192 / roads.extent;
  for (let i = 0; i < roads.length; i++) {
    const f = roads.feature(i);
    const p = f.properties;
    if (
      !p.is_bridge ||
      p.is_tunnel ||
      (p.kind !== "path" &&
        p.kind !== "minor_road" &&
        p.kind !== "major_road" &&
        p.kind !== "highway")
    )
      continue;
    const width = halfWidth(p) / metres;
    for (const line of f.pointsArray ?? f.loadGeometry()) {
      for (let j = 1; j < line.length; j++) {
        if (spans.length === 64) return [];
        const a = line[j - 1] as Point,
          b = line[j] as Point;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d)
          spans.push({
            x: a.x * scale,
            y: a.y * scale,
            nx: -dy / d,
            ny: dx / d,
            length: d * scale,
            width,
          });
      }
    }
  }
  return spans;
}

// A bridge and its separately mapped footway can overlap. Suppress only
// the edge inside a parallel deck. A crossing or a gap keeps both rails.
export function sharedEdges(
  spans: Span[],
  a: Point,
  b: Point,
  nx: number,
  ny: number,
  width: number,
) {
  let mask = 0;
  for (const s of spans) {
    const dot = nx * s.nx + ny * s.ny;
    if (Math.abs(dot) < 0.975) continue;
    const x = (a.x + b.x) / 2 - s.x,
      y = (a.y + b.y) / 2 - s.y;
    const u = x * s.ny - y * s.nx;
    // Cover the middle half, not just a point on a much longer guard.
    const dx = (b.x - a.x) / 4,
      dy = (b.y - a.y) / 4;
    const du = Math.abs(dx * s.ny - dy * s.nx);
    if (u < du || u > s.length - du) continue;
    const v = x * s.nx + y * s.ny;
    const inside = s.width - 1 - Math.abs(dx * s.nx + dy * s.ny);
    if (Math.abs(v - dot * width) < inside) mask |= 1;
    if (Math.abs(v + dot * width) < inside) mask |= 2;
  }
  return mask;
}
