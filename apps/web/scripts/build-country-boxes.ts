/**
 * Writes src/map/basemap/country-boxes.ts from the outlines in countries.ts: per country a few
 * large rectangles well inside its outline, and its bounding box. The shield filters ask these
 * first (shields.ts `where`): MapLibre's `within` reprojects every vertex of its polygon and
 * tests every road segment against every edge, on each road of each tile in each shield layer,
 * and a rectangle has four edges. Run it after build-country-outlines.ts:
 *
 *   node scripts/build-country-boxes.ts
 */
import { writeFileSync } from "node:fs";
import { COUNTRY_OUTLINES, type Country } from "../src/map/basemap/countries.ts";

type Point = [number, number];
/** [west, south, east, north] */
export type Box = [number, number, number, number];

/** Grid cell (degrees); a rectangle is made of whole cells. */
const CELL = 0.05;
/** How far a rectangle stays inside the outline (degrees, ~2 km). */
const MARGIN = 0.02;
/** Rectangles per country: each costs MapLibre five more vertices per road. */
const COUNT: Record<Country, number> = { DE: 10, NL: 5, BE: 4, LU: 2 };

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t =
    dx === 0 && dy === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Rings of a MultiPolygon, holes included (even-odd: a hole makes a point outside). */
function rings(country: Country): Point[][] {
  return (COUNTRY_OUTLINES[country].coordinates as unknown as Point[][][]).flat();
}

function inside(p: Point, all: Point[][]): boolean {
  let odd = false;
  for (const ring of all)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i] as Point;
      const b = ring[j] as Point;
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      )
        odd = !odd;
    }
  return odd;
}

function bounds(all: Point[][]): Box {
  const points = all.flat();
  return [
    Math.min(...points.map((p) => p[0])),
    Math.min(...points.map((p) => p[1])),
    Math.max(...points.map((p) => p[0])),
    Math.max(...points.map((p) => p[1])),
  ];
}

/** The largest rectangle of true cells (histogram method): [row, col, rows, cols]. */
function largest(grid: boolean[][]): [number, number, number, number] {
  const cols = grid[0]?.length ?? 0;
  const heights = new Array<number>(cols).fill(0);
  let best: [number, number, number, number] = [0, 0, 0, 0];
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < cols; c++) heights[c] = grid[r]?.[c] ? (heights[c] as number) + 1 : 0;
    const stack: number[] = [];
    for (let c = 0; c <= cols; c++) {
      const h = c === cols ? 0 : (heights[c] as number);
      while (stack.length && (heights[stack[stack.length - 1] as number] as number) >= h) {
        const top = stack.pop() as number;
        const height = heights[top] as number;
        const left = stack.length ? (stack[stack.length - 1] as number) + 1 : 0;
        const width = c - left;
        if (height * width > best[2] * best[3]) best = [r - height + 1, left, height, width];
      }
      stack.push(c);
    }
  }
  return best;
}

export function boxesOf(country: Country): { inner: Box[]; bounds: Box; covered: number } {
  const all = rings(country);
  const [west, south, east, north] = bounds(all);
  const cols = Math.ceil((east - west) / CELL);
  const rows = Math.ceil((north - south) / CELL);
  const half = Math.hypot(CELL, CELL) / 2;
  const edges = all.flatMap((ring) =>
    ring.map((p, i): [Point, Point] => [p, ring[(i + 1) % ring.length] as Point]),
  );
  const grid: boolean[][] = [];
  let total = 0;
  for (let r = 0; r < rows; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < cols; c++) {
      const center: Point = [west + (c + 0.5) * CELL, south + (r + 0.5) * CELL];
      const ok =
        inside(center, all) &&
        edges.every(([a, b]) => segmentDistance(center, a, b) > half + MARGIN);
      row.push(ok);
      if (inside(center, all)) total++;
    }
    grid.push(row);
  }
  const inner: Box[] = [];
  let covered = 0;
  for (let i = 0; i < COUNT[country]; i++) {
    const [r, c, h, w] = largest(grid);
    if (!h || !w) break;
    covered += h * w;
    for (let y = r; y < r + h; y++)
      for (let x = c; x < c + w; x++) (grid[y] as boolean[])[x] = false;
    const round = (n: number) => Math.round(n * 1000) / 1000;
    inner.push([
      round(west + c * CELL),
      round(south + r * CELL),
      round(west + (c + w) * CELL),
      round(south + (r + h) * CELL),
    ]);
  }
  const pad = 0.01;
  const round = (n: number, up: boolean) => (up ? Math.ceil(n * 100) : Math.floor(n * 100)) / 100;
  return {
    inner,
    bounds: [
      round(west - pad, false),
      round(south - pad, false),
      round(east + pad, true),
      round(north + pad, true),
    ],
    covered: covered / total,
  };
}

if (import.meta.main) {
  const out: Record<string, { inner: Box[]; bounds: Box }> = {};
  for (const country of Object.keys(COUNTRY_OUTLINES) as Country[]) {
    const { inner, bounds, covered } = boxesOf(country);
    out[country] = { inner, bounds };
    console.log(country, `${inner.length} rectangles, ${Math.round(covered * 100)}% of the area`);
  }
  writeFileSync(
    new URL("../src/map/basemap/country-boxes.ts", import.meta.url),
    `/**
 * Rectangles well inside each country's outline, and its bounding box ([west, south, east,
 * north]): cheap first checks for the shield filters (shields.ts \`where\`). Generated by
 * scripts/build-country-boxes.ts from countries.ts; do not edit.
 */
import type { Country } from "./countries.ts";

export type Box = [number, number, number, number];

export const COUNTRY_BOXES: Record<Country, { inner: Box[]; bounds: Box }> = ${JSON.stringify(out)};
`,
  );
}
