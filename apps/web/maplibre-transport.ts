import { halfWidth, sharedEdges, spans } from "./maplibre-bridges.ts";
import { type Bucket, bufferOnly, type Outline, type Point } from "./maplibre-roofs.ts";
import { inside, unit } from "./maplibre-sites.ts";
import { mesh } from "./maplibre-structures.ts";
import { raisedTrack, type Viaducts } from "./maplibre-viaducts.ts";
import { clearPaths, type Paths } from "./maplibre-woods.ts";

type Section = [width: number, height: number, light: number][];
// One transverse profile, in metres relative to the track centre. From a
// distance the steel strips are narrower than a pixel. Shade them on the bed.
const ballast: Section = [
  [-1.82, 0.02, 36],
  [-1.42, 0.15, 52],
  [1.42, 0.15, 52],
  [1.82, 0.02, 33],
];
const track: Section = [
  [-1.82, 0.02, 36],
  [-1.42, 0.15, 52],
  [-0.84, 0.15, 42],
  [-0.81, 0.31, 58],
  [-0.69, 0.31, 58],
  [-0.66, 0.15, 38],
  [0.66, 0.15, 42],
  [0.69, 0.31, 58],
  [0.81, 0.31, 58],
  [0.84, 0.15, 38],
  [1.42, 0.15, 52],
  [1.82, 0.02, 33],
];
const embedded: Section = [
  [-1.06, 0.025, 52],
  [1.06, 0.025, 52],
];

interface Road {
  kind?: string;
  kind_detail?: string;
  is_bridge?: boolean;
  is_link?: boolean;
}

export interface Transport extends Paths {
  terrain?: boolean;
  passages?: Outline[];
  viaducts?: Viaducts;
  bridges?: ReturnType<typeof spans>;
}

/** Give short crossings a shallow ramp at the mapped abutments. At a
 * clipped end the deck continues at full height onto the next tile. */
function approaches(line: Point[], metres: number, pad: number) {
  const clipped = (p: Point) =>
    p.x <= -pad || p.y <= -pad || p.x >= 8192 + pad || p.y >= 8192 + pad;
  const start = line[0] as Point,
    end = line[line.length - 1] as Point;
  const first = !clipped(start),
    last = !clipped(end);
  if (!first && !last) return line;
  const ramp = Math.min(5 / metres, pad * 0.88);
  const a = line[1] as Point,
    b = line[line.length - 2] as Point;
  const cut = (p: Point, q: Point) => {
    const dx = q.x - p.x,
      dy = q.y - p.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 2 * ramp) return { x: p.x + (dx * ramp) / d, y: p.y + (dy * ramp) / d };
  };
  const entry = first && cut(start, a);
  const exit = last && cut(end, b);
  const out: (Point & { lift?: number })[] = [first ? { ...start, lift: 0 } : start];
  if (entry) out.push(entry);
  if (!entry && !exit && line.length === 2 && first && last) {
    const dx = start.x - end.x,
      dy = start.y - end.y;
    out.push({
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
      lift: Math.min(1, (Math.sqrt(dx * dx + dy * dy) * metres) / 8),
    });
  }
  for (let i = 1; i < line.length - 1; i++) out.push(line[i] as Point);
  if (exit) out.push(exit);
  out.push(last ? { ...end, lift: 0 } : end);
  return out;
}

/** Each vertex of the source line gets one cross-section, shared by
 * both adjoining segments. The bisector joins the rails around bends.
 * Independent lines of a switch mustn't be joined to each other. */
export function transport(
  bucket: Bucket,
  tile: Point & { z: number },
  road: Road,
  lines: Point[][],
  local?: Transport,
) {
  const { terrain, passages, viaducts } = local ?? {};
  const { kind, kind_detail: detail } = road;
  const rail = kind === "rail",
    tram = detail === "tram",
    pier = detail === "pier";
  const major = kind === "major_road" || kind === "highway";
  const bridge = road.is_bridge && !pier;
  const profile = tram ? embedded : tile.z >= 19 ? track : ballast;
  const metres = unit(tile);
  const gauge = detail === "narrow_gauge" ? 0.75 : 1;
  const width = pier ? 0.94 : rail ? 2.16 : halfWidth(road);
  // With terrain MapLibre drapes routes and traffic on the ground.
  // Keep the road surface in that pass so it cannot hide the directions.
  const ramp = bridge && (rail || !terrain);
  const lift = ramp ? (rail ? 1.25 : 1.05) : pier ? 0.69 : 0;
  // Same buffer as the overzoomed road mask.
  const pad = Math.min(8190, Math.max(256, 64 * 2 ** (tile.z - 15)));
  const guard = bridge && !rail && tile.z >= 17;
  if (guard && local?.roads) local.bridges ??= spans(local.roads, metres);
  const adjacent = guard && local?.bridges;
  if (!rail && !ramp && !pier && !guard) return;
  // The bisector at a bend can extend to twice the profile width.
  const radius = (2 * width) / metres;
  // Where roads cross or share the track let the draped route cover it.
  // Reuse the canopy's road mask, once per terrain tile with surface tracks.
  const cells = Math.ceil((8192 * metres) / 1.52);
  const margin = Math.ceil((pad * cells) / 8192) + 1;
  const size = cells + 2 * margin;
  const streets = rail && terrain && local?.roads ? local : undefined;
  if (streets) streets.clear ??= clearPaths(streets, size, margin);
  const cell = (x: number) => margin + Math.floor((x * cells) / 8192);
  for (const raw of lines) {
    if (raw.length < 2 || bufferOnly(raw, radius)) continue;
    if (bridge && kind === "path" && passages) {
      // A footway inside an enclosed walkway already has a deck.
      const a = raw[0] as Point,
        b = raw[1] as Point;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (passages.some((p) => inside(middle, p.ring, p.factor))) continue;
    }
    let line: (Point & { lift?: number; deck?: number })[] = ramp
      ? approaches(raw, metres, pad)
      : raw;
    let deck = ramp || pier;
    const arches = rail && !tram ? viaducts : undefined;
    if (arches || terrain) {
      const sampled = raisedTrack(line, arches, metres, terrain ? (streets ? 4.5 : 9) : undefined);
      line = sampled.line;
      deck ||= sampled.raised;
    }
    const stride = (rail ? profile.length : 0) + (deck ? 4 : 0) + (guard ? 4 : 0);
    let a = line[0] as Point & { lift?: number; deck?: number };
    let along = 0,
      mx = 0,
      my = 0,
      remaining = 0;
    let m: ReturnType<typeof mesh>;
    const section = (p: typeof a, nx: number, ny: number, v: number, join: boolean, shared = 0) => {
      const street = streets?.clear?.[cell(p.y) * size + cell(p.x)];
      const below = bridge ? street === 2 : street;
      const h = below && !p.deck ? -0.5 : Math.max(lift * (p.lift ?? 1), p.deck ?? 0);
      const grade = (p.deck ?? 0) > 1.25 ? 64 : 0;
      const add = (
        offset: number,
        z: number,
        shade: number,
        material: number,
        u: number,
        connect: boolean,
        back = false,
      ) => {
        const q = offset / metres;
        const id = m.add(p.x + q * nx, p.y + q * ny, h + z, material + grade, shade, u, v);
        if (!join || !connect) return;
        const prev = id - stride;
        m.tri(prev - 1, prev, id - 1);
        m.tri(prev, id, id - 1);
        if (back) {
          m.tri(prev - 1, id - 1, prev);
          m.tri(prev, id - 1, id);
        }
      };
      if (rail)
        for (let j = 0; j < profile.length; j++) {
          const [w, z, shade] = profile[j] as Section[number];
          add(w * gauge, terrain ? z + 0.08 : z, shade, tram ? 1 : 0, w, j > 0);
        }
      if (deck) {
        const material = pier ? 17 : rail ? 19 : major ? 20 : 21;
        add(-width, -0.63, 30, material, -1, false);
        add(-width, 0, 52, material, -1, true);
        add(width, 0, 52, material, 1, true);
        add(width, -0.63, 26, material, 1, true);
      }
      if (guard)
        for (const side of [-width, width]) {
          add(side, 0, 36, 22, 0, false);
          add(side, 1.08, 58, 22, 1, !(shared & (side < 0 ? 1 : 2)), true);
        }
    };
    for (let i = 1; i < line.length; i++) {
      const b = line[i] as typeof a;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.sqrt(dx * dx + dy * dy);
      if (!d) continue;
      const x = -dy / d,
        y = dx / d;
      if (!mx && !my) {
        mx = x;
        my = y;
      }
      // Both the segment index and the texture coordinates use shorts.
      // Split long runs at a shared section, preserving sleeper phase.
      const distance = d * metres;
      if (!remaining || along + distance > 1010) {
        remaining = Math.min(512, line.length - i);
        m = mesh(bucket, (remaining + 1) * stride);
        along %= 10;
        section(a, mx, my, along, false);
      }
      let nx = x,
        ny = y;
      let split = false;
      let c = line[i + 1];
      while (c && c.x === b.x && c.y === b.y) c = line[++i + 1];
      if (c) {
        const vx = b.y - c.y,
          vy = c.x - b.x;
        const next = Math.sqrt(vx * vx + vy * vy);
        // A switch can be encoded as a single line doubling back along
        // another branch. Beyond the mitre limit the bisector pinches the
        // bed to a point. End this strip and start the next at full width.
        const sum = next + vx * x + vy * y;
        split = rail && sum < 0.5 * next;
        if (!split) {
          const divisor = Math.max(0.5 * next, sum);
          nx = (x * next + vx) / divisor;
          ny = (y * next + vy) / divisor;
        }
      }
      along += distance;
      const shared =
        adjacent && adjacent.length > 1 ? sharedEdges(adjacent, a, b, x, y, width / metres) : 0;
      section(b, nx, ny, along, true, shared);
      remaining = split ? 0 : remaining - 1;
      a = b;
      mx = split ? 0 : nx;
      my = split ? 0 : ny;
    }
  }
}
