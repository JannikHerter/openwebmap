import type { Position } from "@openwebmap/shared";
import { EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import type { Sighting } from "./sightings.ts";

/**
 * Where a sign stands and where it looks, from the photos that show it.
 *
 * Every sighting is a line of sight. Two lines of the same kind of sign that cross where both
 * photos would see a sign of a plausible, equal size are a candidate. The candidate most lines
 * agree with becomes a sign (the least-squares crossing of its lines), its lines are used up,
 * and the next one follows. A sign seen from one spot only has no crossing and is left out.
 */

export interface PlacedSign {
  code: string;
  lngLat: Position;
  /** Where its face looks, in degrees clockwise from north: traffic it speaks to comes from there. */
  facing: number;
  /** Its height in metres, as the photos suggest. */
  sizeM: number;
  /** The nearest photo first. */
  seen: Array<{ sighting: Sighting; distanceM: number }>;
  photos: number;
  runs: number;
  firstSeen: string;
  lastSeen: string;
}

const RAD = Math.PI / 180;
/** Farther signs are too few pixels wide, and their crossings too flat. */
const MAX_DISTANCE_M = 45;
const MAX_BETWEEN_PHOTOS_M = 60;
/** Lines that cross flatter say nothing about the distance. */
const MIN_CROSSING = Math.sin(6 * RAD);
const BEARING_TOLERANCE = 3 * RAD;
const MIN_TOLERANCE_M = 0.8;
const SIZE_M = [0.28, 1.25] as const;
/** ln: the two sizes may differ by this factor (1.42). */
const SIZE_TOLERANCE = 0.35;
const VOTE_RADIUS_M = 1.5;

interface Ray {
  x: number;
  y: number;
  /** Direction. */
  dx: number;
  dy: number;
  sighting: Sighting;
}

/** Points in square cells, to look only at near ones. */
class Grid {
  private readonly cells = new Map<string, number[]>();
  private readonly size: number;
  private readonly at: (i: number) => { x: number; y: number };

  constructor(count: number, size: number, at: (i: number) => { x: number; y: number }) {
    this.size = size;
    this.at = at;
    for (let i = 0; i < count; i++) {
      const p = at(i);
      const key = `${Math.floor(p.x / size)} ${Math.floor(p.y / size)}`;
      const cell = this.cells.get(key);
      if (cell) cell.push(i);
      else this.cells.set(key, [i]);
    }
  }

  near(x: number, y: number, radius: number): number[] {
    const out: number[] = [];
    const reach = Math.ceil(radius / this.size);
    const cx = Math.floor(x / this.size);
    const cy = Math.floor(y / this.size);
    for (let i = cx - reach; i <= cx + reach; i++) {
      for (let j = cy - reach; j <= cy + reach; j++) {
        for (const k of this.cells.get(`${i} ${j}`) ?? []) {
          const p = this.at(k);
          if ((p.x - x) ** 2 + (p.y - y) ** 2 <= radius * radius) out.push(k);
        }
      }
    }
    return out.sort((a, b) => a - b);
  }

  remove(i: number): void {
    const p = this.at(i);
    const cell = this.cells.get(`${Math.floor(p.x / this.size)} ${Math.floor(p.y / this.size)}`);
    const at = cell?.indexOf(i) ?? -1;
    if (at >= 0) cell?.splice(at, 1);
  }
}

/**
 * How many points lie around each point. A sign in a hundred photos has thousands of candidates in
 * one spot, so this compares each with each, in flat arrays that lie cell by cell.
 */
function neighbours(points: Array<{ x: number; y: number }>, radius: number): Uint32Array {
  const cells = new Map<string, number[]>();
  points.forEach((p, i) => {
    const key = `${Math.floor(p.x / radius)} ${Math.floor(p.y / radius)}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  });
  const flat = new Map<string, { xs: Float64Array; ys: Float64Array }>();
  for (const [key, cell] of cells) {
    flat.set(key, {
      xs: Float64Array.from(cell, (i) => (points[i] as { x: number }).x),
      ys: Float64Array.from(cell, (i) => (points[i] as { y: number }).y),
    });
  }
  const counts = new Uint32Array(points.length);
  for (const [key, cell] of cells) {
    const [cx = 0, cy = 0] = key.split(" ").map(Number);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        const other = flat.get(`${i} ${j}`);
        if (other) countWithin(points, cell, other.xs, other.ys, radius * radius, counts);
      }
    }
  }
  return counts;
}

function countWithin(
  points: Array<{ x: number; y: number }>,
  of: number[],
  xs: Float64Array,
  ys: Float64Array,
  radius2: number,
  counts: Uint32Array,
): void {
  for (const i of of) {
    const { x, y } = points[i] as { x: number; y: number };
    let n = 0;
    for (let k = 0; k < xs.length; k++) {
      const dx = (xs[k] as number) - x;
      const dy = (ys[k] as number) - y;
      if (dx * dx + dy * dy <= radius2) n++;
    }
    counts[i] = (counts[i] as number) + n;
  }
}

/** Places the signs of an area of some kilometres (one flat plane is fitted to it). */
export function placeSigns(all: Sighting[]): PlacedSign[] {
  const first = all[0];
  if (!first) return [];
  const ky = EARTH_RADIUS_M * RAD;
  const kx = ky * Math.cos(first.lngLat[1] * RAD);
  const [lng0, lat0] = first.lngLat;
  const byCode = new Map<string, Ray[]>();
  for (const sighting of all) {
    const ray: Ray = {
      x: (sighting.lngLat[0] - lng0) * kx,
      y: (sighting.lngLat[1] - lat0) * ky,
      dx: Math.sin(sighting.bearing),
      dy: Math.cos(sighting.bearing),
      sighting,
    };
    const rays = byCode.get(sighting.code);
    if (rays) rays.push(ray);
    else byCode.set(sighting.code, [ray]);
  }
  const signs: PlacedSign[] = [];
  for (const [code, rays] of byCode) {
    for (const { x, y, members } of crossings(rays)) {
      signs.push(describe(code, [lng0 + x / kx, lat0 + y / ky], x, y, members));
    }
  }
  return signs;
}

interface Candidate {
  x: number;
  y: number;
  a: number;
  b: number;
  sizeM: number;
}

function crossings(rays: Ray[]): Array<{ x: number; y: number; members: Ray[] }> {
  const ray = (i: number) => rays[i] as Ray;
  const cameras = new Grid(rays.length, MAX_BETWEEN_PHOTOS_M / 3, ray);
  const candidates: Candidate[] = [];
  for (let a = 0; a < rays.length; a++) {
    const p = ray(a);
    for (const b of cameras.near(p.x, p.y, MAX_BETWEEN_PHOTOS_M)) {
      if (b <= a) continue;
      const q = ray(b);
      const cross = p.dx * q.dy - p.dy * q.dx;
      if (Math.abs(cross) < MIN_CROSSING) continue;
      const ex = q.x - p.x;
      const ey = q.y - p.y;
      const toP = (ex * q.dy - ey * q.dx) / cross;
      const toQ = (ex * p.dy - ey * p.dx) / cross;
      if (!(toP > 1.5 && toQ > 1.5 && toP < MAX_DISTANCE_M && toQ < MAX_DISTANCE_M)) continue;
      const sizeP = toP * p.sighting.height;
      const sizeQ = toQ * q.sighting.height;
      if (Math.min(sizeP, sizeQ) < SIZE_M[0] || Math.max(sizeP, sizeQ) > SIZE_M[1]) continue;
      if (Math.abs(Math.log(sizeP / sizeQ)) > SIZE_TOLERANCE) continue;
      candidates.push({
        x: p.x + p.dx * toP,
        y: p.y + p.dy * toP,
        a,
        b,
        sizeM: (sizeP + sizeQ) / 2,
      });
    }
  }
  const votes = neighbours(candidates, VOTE_RADIUS_M);
  const order = candidates
    .map((c, i) => ({ c, i, votes: votes[i] as number }))
    .sort((l, r) => r.votes - l.votes || l.i - r.i);
  const free = rays.map(() => true);
  const out: Array<{ x: number; y: number; members: Ray[] }> = [];
  for (const { c } of order) {
    if (!free[c.a] || !free[c.b]) continue;
    const near = cameras.near(c.x, c.y, MAX_DISTANCE_M + 5);
    let point: { x: number; y: number } | undefined = c;
    let agreeing: number[] = [];
    for (let round = 0; round < 3 && point; round++) {
      const at: { x: number; y: number } = point;
      agreeing = near.filter((i) => agrees(ray(i), at.x, at.y, c.sizeM));
      point = agreeing.length >= 2 ? meet(agreeing.map(ray), at) : undefined;
    }
    if (!point) continue;
    for (const i of agreeing) {
      free[i] = false;
      cameras.remove(i);
    }
    out.push({ ...point, members: agreeing.map(ray) });
  }
  return out;
}

function agrees(ray: Ray, x: number, y: number, sizeM: number): boolean {
  const vx = x - ray.x;
  const vy = y - ray.y;
  const distance = Math.hypot(vx, vy);
  if (distance < 1 || distance > MAX_DISTANCE_M) return false;
  if (vx * ray.dx + vy * ray.dy <= 0) return false;
  const off = Math.abs(vx * ray.dy - vy * ray.dx);
  if (off > Math.max(distance * BEARING_TOLERANCE, MIN_TOLERANCE_M)) return false;
  return Math.abs(Math.log((distance * ray.sighting.height) / sizeM)) < SIZE_TOLERANCE;
}

/** The point nearest to all lines; near photos count more (an angle is less off at 5 m than at 40). */
function meet(rays: Ray[], from: { x: number; y: number }): { x: number; y: number } | undefined {
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let bx = 0;
  let by = 0;
  for (const r of rays) {
    const weight = 1 / Math.max(Math.hypot(from.x - r.x, from.y - r.y), 3) ** 2;
    const nx = r.dy;
    const ny = -r.dx;
    const n = nx * r.x + ny * r.y;
    xx += weight * nx * nx;
    xy += weight * nx * ny;
    yy += weight * ny * ny;
    bx += weight * nx * n;
    by += weight * ny * n;
  }
  const det = xx * yy - xy * xy;
  if (Math.abs(det) < 1e-12) return undefined;
  return { x: (yy * bx - xy * by) / det, y: (xx * by - xy * bx) / det };
}

function describe(
  code: string,
  lngLat: Position,
  x: number,
  y: number,
  members: Ray[],
): PlacedSign {
  const seen = members
    .map(({ sighting, ...r }) => ({ sighting, distanceM: Math.hypot(r.x - x, r.y - y) }))
    .sort((a, b) => a.distanceM - b.distanceM);
  const sizes = seen.map((s) => s.distanceM * s.sighting.height).sort((a, b) => a - b);
  const dates = seen.map((s) => s.sighting.takenAt).sort();
  return {
    code,
    lngLat,
    facing: facing(x, y, members),
    sizeM: sizes[sizes.length >> 1] as number,
    seen,
    photos: new Set(seen.map((s) => s.sighting.photo)).size,
    runs: new Set(seen.map((s) => s.sighting.run)).size,
    firstSeen: dates[0] as string,
    lastSeen: dates.at(-1) as string,
  };
}

/**
 * Where the face looks: a round sign seen from the side is narrower than high, by the cosine of
 * the angle. The direction (in steps of 5°) that explains all photos best, and none from behind.
 */
function facing(x: number, y: number, members: Ray[]): number {
  let best = 0;
  let least = Number.POSITIVE_INFINITY;
  const weights = members.reduce((sum, m) => sum + m.sighting.height, 0);
  for (let degrees = 0; degrees < 360; degrees += 5) {
    let misfit = 0;
    let behind = 0;
    for (const m of members) {
      const cos = Math.cos(Math.atan2(m.x - x, m.y - y) - degrees * RAD);
      const narrow = Math.min(m.sighting.width / m.sighting.height, 1);
      misfit += (Math.max(cos, 0) - narrow) ** 2 * (m.sighting.height / weights);
      if (cos < 0.05) behind++;
    }
    misfit += (behind / members.length) * 0.5;
    if (misfit < least) {
      least = misfit;
      best = degrees;
    }
  }
  return best;
}
