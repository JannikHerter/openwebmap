import { setImmediate } from "node:timers/promises";
import { type LatLon, METRES_PER_DEG_LAT, metresPerDegLon } from "./geo.ts";
import { type Reached, walkRadiusM } from "./reach.ts";

/**
 * The area public transport reaches in some minutes, for the map: a circle around each reached
 * stop, as far as one can still walk, and one around the start, all of them merged into one shape per time.
 * The circles are drawn on a grid as the distance to the nearest edge (below 0: inside), and the
 * line where that is 0 is followed (marching squares).
 *
 * An estimate: a circle knows no river. docs/data-sources/transit.md has how often it is wrong.
 */

type Ring = Array<[number, number]>;
export interface ReachArea {
  type: "Feature";
  /** Minutes, named as Valhalla's isochrones do, and where to write them: the northern end of its biggest piece. */
  properties: { contour: number; label: [number, number] };
  geometry: { type: "MultiPolygon"; coordinates: Ring[][] };
}

/** The grid's step where that doesn't take more nodes than MAX_NODES, else as much coarser. */
const STEP_M = 100;
const MAX_NODES = 1_500_000;
/** Smaller gaps are left out: less than the circles are wrong by, and it calms the map. */
const MIN_GAP_M2 = 1_000_000;
/** So are smaller pieces: stops one reaches with less than some 4 minutes to spare. */
const MIN_PIECE_M2 = 250_000;
/** Corners of all areas together: a phone has to draw them. */
const MAX_POINTS = 12_000;

/** One area per time in `contours` (minutes), the largest first. */
export async function reachAreas(
  from: LatLon,
  stops: Reached[],
  contours: number[],
  walkSpeed: number,
  signal?: AbortSignal,
): Promise<ReachArea[]> {
  const circles = [{ ...from, travelS: 0 }, ...stops];
  const found: Array<{ contour: number; grid: Grid; polygons: Ring[][] }> = [];
  for (const contour of [...contours].sort((a, b) => b - a)) {
    // (tens of milliseconds each: others get their turn)
    await setImmediate(undefined, { signal });
    const inTime = circles.filter((c) => c.travelS <= contour * 60);
    const grid = gridOf(inTime);
    const field = new Float32Array(grid.w * grid.h).fill(2 * grid.stepM);
    for (const c of inTime)
      addCircle(grid, field, c, walkRadiusM(contour * 60 - c.travelS, walkSpeed));
    found.push({ contour, grid, polygons: polygonsOf(outlines(grid, field), grid) });
  }
  // (in steps of the grid)
  for (let off = 0.15; ; off *= 1.5) {
    const areas = found.map(({ contour, grid, polygons }): ReachArea => {
      const coordinates = polygons.map((rings) =>
        rings.map((ring) => simplified(ring, off).map((p) => grid.lonLat(p))),
      );
      // (the biggest is the last)
      const [biggest] = coordinates.at(-1) as [Ring];
      const label = biggest.reduce((a, b) => (b[1] > a[1] ? b : a));
      return {
        type: "Feature",
        properties: { contour, label },
        geometry: { type: "MultiPolygon", coordinates },
      };
    });
    const points = areas
      .flatMap((a) => a.geometry.coordinates.flat())
      .reduce((n, r) => n + r.length, 0);
    if (points <= MAX_POINTS || off > 2) return areas;
  }
}

interface Grid {
  w: number;
  h: number;
  stepM: number;
  minLat: number;
  minLon: number;
  dLat: number;
  dLon: number;
  lonLat: (p: [number, number]) => [number, number];
}

/** A grid with room for a circle around each of them, and a node outside on every side. */
function gridOf(points: LatLon[]): Grid {
  let [south, north, west, east] = [90, -90, 180, -180];
  for (const { lat, lon } of points) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const kx = metresPerDegLon((south + north) / 2);
  // (no walk is longer than the longest)
  const margin = walkRadiusM(Number.POSITIVE_INFINITY, 2);
  const [width, height] = [
    (east - west) * kx + 2 * margin,
    (north - south) * METRES_PER_DEG_LAT + 2 * margin,
  ];
  const stepM = Math.max(STEP_M, Math.sqrt((width * height) / MAX_NODES));
  const [dLat, dLon] = [stepM / METRES_PER_DEG_LAT, stepM / kx];
  const minLat = south - margin / METRES_PER_DEG_LAT;
  const minLon = west - margin / kx;
  const round = (deg: number) => Math.round(deg * 1e5) / 1e5;
  return {
    ...{ stepM, minLat, minLon, dLat, dLon },
    w: Math.ceil(width / stepM) + 1,
    h: Math.ceil(height / stepM) + 1,
    lonLat: ([x, y]) => [round(minLon + x * dLon), round(minLat + y * dLat)],
  };
}

function addCircle(grid: Grid, field: Float32Array, at: LatLon, radiusM: number): void {
  const { w, h, stepM } = grid;
  // (one node inside at least, or a short walk would be lost between them)
  const r = Math.max(radiusM, 0.75 * stepM);
  const kx = metresPerDegLon(at.lat) * grid.dLon;
  const [cx, cy] = [(at.lon - grid.minLon) / grid.dLon, (at.lat - grid.minLat) / grid.dLat];
  const [rx, ry] = [r / kx + 1.5, r / stepM + 1.5];
  for (let y = Math.max(0, Math.ceil(cy - ry)); y <= Math.min(h - 1, cy + ry); y++)
    for (let x = Math.max(0, Math.ceil(cx - rx)); x <= Math.min(w - 1, cx + rx); x++) {
      const d = Math.hypot((x - cx) * kx, (y - cy) * stepM) - r;
      const i = y * w + x;
      if (d < (field[i] as number)) field[i] = d;
    }
}

/**
 * Where the line goes through a cell, from side to side (0 south, 1 east, 2 north, 3 west), the
 * inside on its left. By which corners are inside: 1 south-west, 2 south-east, 4 north-east,
 * 8 north-west. With two opposite ones the middle decides whether they are connected.
 */
const THROUGH: number[][] = [
  ...[[], [0, 3], [1, 0], [1, 3], [2, 1], [0, 3, 2, 1], [2, 0], [2, 3]],
  ...[[3, 2], [0, 2], [1, 0, 3, 2], [1, 2], [3, 1], [0, 1], [3, 0], []],
];
const CONNECTED: Record<number, number[]> = { 5: [0, 1, 2, 3], 10: [3, 0, 1, 2] };

/** The closed lines around what is inside, in grid steps: counter-clockwise, gaps clockwise. */
function outlines({ w, h }: Grid, field: Float32Array): Ring[] {
  // an edge between two nodes: twice its first node, plus one if it goes north
  const edge = (x: number, y: number, side: number) =>
    2 * ((side === 2 ? y + 1 : y) * w + (side === 1 ? x + 1 : x)) + (side % 2);
  const next = new Map<number, number>();
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      const [a, b] = [field[i] as number, field[i + 1] as number];
      const [d, c] = [field[i + w] as number, field[i + w + 1] as number];
      const inside = (a < 0 ? 1 : 0) + (b < 0 ? 2 : 0) + (c < 0 ? 4 : 0) + (d < 0 ? 8 : 0);
      if (inside === 0 || inside === 15) continue;
      const sides = (a + b + c + d < 0 && CONNECTED[inside]) || (THROUGH[inside] as number[]);
      for (let k = 0; k < sides.length; k += 2)
        next.set(edge(x, y, sides[k] as number), edge(x, y, sides[k + 1] as number));
    }
  const point = (e: number): [number, number] => {
    const i = e >> 1;
    const north = e % 2 === 1;
    const [a, b] = [field[i] as number, field[i + (north ? w : 1)] as number];
    const part = a / (a - b);
    const [x, y] = [i % w, Math.floor(i / w)];
    return north ? [x, y + part] : [x + part, y];
  };
  const rings: Ring[] = [];
  for (const start of next.keys()) {
    const ring: Ring = [];
    for (let e: number | undefined = start; e !== undefined; ) {
      const to: number | undefined = next.get(e);
      if (to === undefined) break;
      next.delete(e);
      ring.push(point(e));
      e = to;
    }
    rings.push(ring);
  }
  return rings;
}

/** Twice the area, positive when counter-clockwise. */
function area2(ring: Ring): number {
  let sum = 0;
  let [px, py] = ring.at(-1) as [number, number];
  for (const [x, y] of ring) {
    sum += px * y - x * py;
    [px, py] = [x, y];
  }
  return sum;
}

/** Each outline with the gaps in it, the smallest first. Small ones are left out, but never the biggest. */
function polygonsOf(rings: Ring[], { stepM }: Grid): Ring[][] {
  const outer: Array<{ rings: Ring[]; size: number; box: [number, number, number, number] }> = [];
  const gaps: Ring[] = [];
  for (const ring of rings) {
    const size = area2(ring) / 2;
    if (size > 0) {
      const box: [number, number, number, number] = [
        ...[Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
        ...[Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
      ] as [number, number, number, number];
      for (const [x, y] of ring) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
      outer.push({ rings: [ring], size, box });
    } else if (-size * stepM * stepM >= MIN_GAP_M2) gaps.push(ring);
  }
  outer.sort((a, b) => a.size - b.size);
  const small = outer.findIndex((o) => o.size * stepM * stepM >= MIN_PIECE_M2);
  outer.splice(0, small < 0 ? outer.length - 1 : small);
  for (const gap of gaps) {
    const [x, y] = gap[0] as [number, number];
    outer
      .find(
        ({ box, rings: [ring] }) =>
          x >= box[0] && y >= box[1] && x <= box[2] && y <= box[3] && isIn(x, y, ring as Ring),
      )
      ?.rings.push(gap);
  }
  return outer.map((o) => o.rings);
}

function isIn(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  let [px, py] = ring.at(-1) as [number, number];
  for (const [qx, qy] of ring) {
    if (qy > y !== py > y && x < ((px - qx) * (y - qy)) / (py - qy) + qx) inside = !inside;
    [px, py] = [qx, qy];
  }
  return inside;
}

/** The ring closed, without the corners that are less than `off` beside the line (Douglas-Peucker). */
function simplified(ring: Ring, off: number): Ring {
  const n = ring.length;
  const at = (i: number) => ring[i % n] as [number, number];
  const keep = new Set<number>([0]);
  const between = (from: number, to: number) => {
    const [ax, ay] = at(from);
    const [dx, dy] = [at(to)[0] - ax, at(to)[1] - ay];
    const length = Math.hypot(dx, dy);
    let [far, most] = [0, off];
    for (let i = from + 1; i < to; i++) {
      const [x, y] = [at(i)[0] - ax, at(i)[1] - ay];
      const d = length ? Math.abs(x * dy - y * dx) / length : Math.hypot(x, y);
      if (d > most) [far, most] = [i, d];
    }
    if (!far) return;
    keep.add(far);
    between(from, far);
    between(far, to);
  };
  // (never less than a triangle)
  const third = Math.floor(n / 3);
  for (const i of n > 3 ? [third, 2 * third] : [1, 2]) keep.add(i);
  const fixed = [...keep].sort((a, b) => a - b);
  for (const [k, i] of fixed.entries()) between(i, fixed[k + 1] ?? n);
  return [...[...keep].sort((a, b) => a - b).map(at), at(0)];
}
