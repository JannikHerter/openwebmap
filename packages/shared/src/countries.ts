import { BORDER_LINES, BORDERS } from "./borders.ts";
import type { BBox, Position } from "./index.ts";
import { decodePolyline } from "./polyline.ts";

/**
 * Which European country a point is in (scripts/data/country-borders.ts has the borders, from
 * OSM). They are up to ~330 m off on land, so a house right at a border can come out on the
 * wrong side: where the search index says a place's country, that comes first. The territorial
 * waters count. The Android port is core/geo/Countries.kt.
 */

/** A border line as x, y, x, y … with the box around it. */
interface Line {
  points: Float64Array;
  west: number;
  south: number;
  east: number;
  north: number;
}
interface Area {
  code: string;
  lines: Line[];
  west: number;
  south: number;
  east: number;
  north: number;
}

function decode(text: string): Line {
  const small = text.startsWith("5");
  const points = decodePolyline(small ? text.slice(1) : text, small ? 5 : 3);
  const line = {
    points: new Float64Array(points.length * 2),
    west: 180,
    south: 90,
    east: -180,
    north: -90,
  };
  points.forEach(([x, y], i) => {
    line.points[2 * i] = x;
    line.points[2 * i + 1] = y;
    grow(line, x, y, x, y);
  });
  return line;
}

function grow(box: Omit<Line, "points">, w: number, s: number, e: number, n: number) {
  box.west = Math.min(box.west, w);
  box.south = Math.min(box.south, s);
  box.east = Math.max(box.east, e);
  box.north = Math.max(box.north, n);
}

function decodeAreas(): Area[] {
  const lines = BORDER_LINES.flatMap((text) => text.split(" ")).map(decode);
  const areas = Object.entries(BORDERS).map(([code, runs]) => {
    const area: Area = { code, lines: [], west: 180, south: 90, east: -180, north: -90 };
    for (const run of runs.split(",")) {
      const [from = 0, to = from] = run.split("-").map(Number);
      for (const line of lines.slice(from, to + 1)) {
        area.lines.push(line);
        grow(area, line.west, line.south, line.east, line.north);
      }
    }
    return area;
  });
  // where two countries claim the same land, the smaller one gets it
  const size = (a: Area) => (a.east - a.west) * (a.north - a.south);
  return areas.sort((a, b) => size(a) - size(b));
}

/** Whether a ray from the point to the east crosses the line an odd number of times. */
function crosses(line: Line, x: number, y: number): boolean {
  if (y < line.south || y >= line.north || x >= line.east) return false;
  const { points } = line;
  const last = points.length - 2;
  // all of it is to the east: only its ends matter
  if (x < line.west) return (points[1] as number) > y !== (points[last + 1] as number) > y;
  let odd = false;
  for (let i = 0; i < last; i += 2) {
    const y1 = points[i + 1] as number;
    const y2 = points[i + 3] as number;
    if (y1 > y === y2 > y) continue;
    const x1 = points[i] as number;
    const x2 = points[i + 2] as number;
    if (x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) odd = !odd;
  }
  return odd;
}

let areas: Area[] | undefined;

/** ISO code in lower case ("de"; "xk" is Kosovo); undefined outside the countries we know. */
export function countryAt([x, y]: Position): string | undefined {
  areas ??= decodeAreas();
  for (const area of areas) {
    if (x < area.west || x > area.east || y < area.south || y > area.north) continue;
    let inside = false;
    for (const line of area.lines) if (crosses(line, x, y)) inside = !inside;
    if (inside) return area.code;
  }
  return undefined;
}

/** The box around a country and its waters; undefined for one we don't know. */
export function countryBox(code: string): BBox | undefined {
  areas ??= decodeAreas();
  const area = areas.find((a) => a.code === code);
  return area && [area.west, area.south, area.east, area.north];
}

/** The countries whose borders we have. */
export const KNOWN_COUNTRIES: ReadonlySet<string> = new Set(Object.keys(BORDERS));

/** Points this close (degrees) are the same: the borders are rounded to 0.001. */
const SAME = 1e-9;

/**
 * A country's borders as closed rings, territorial waters included: the lines above, put
 * together at their ends. An island or an enclave is a ring of its own, so fill them even-odd.
 */
export function countryRings(code: string): Position[][] {
  areas ??= decodeAreas();
  const lines = (areas.find((a) => a.code === code)?.lines ?? []).map(({ points }) =>
    Array.from(
      { length: points.length / 2 },
      (_, i): Position => [points[2 * i] as number, points[2 * i + 1] as number],
    ),
  );
  const same = (a: Position | undefined, b: Position | undefined) =>
    a !== undefined &&
    b !== undefined &&
    Math.abs(a[0] - b[0]) < SAME &&
    Math.abs(a[1] - b[1]) < SAME;
  const rings: Position[][] = [];
  for (let ring = lines.pop(); ring; ring = lines.pop()) {
    while (!same(ring[0], ring.at(-1))) {
      const end = ring.at(-1);
      const i = lines.findIndex((l) => same(l[0], end) || same(l.at(-1), end));
      const [next] = i < 0 ? [] : lines.splice(i, 1);
      if (!next) break;
      ring.push(...(same(next[0], end) ? next : next.reverse()).slice(1));
    }
    rings.push(ring);
  }
  return rings;
}
