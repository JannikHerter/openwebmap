/**
 * Writes src/map/basemap/countries.ts: simplified outlines of the countries our road shields
 * are styled for (the style finds a road's country with `within`, ADR 0015). From Natural
 * Earth's 1:10m admin-0 countries (public domain):
 *
 *   curl -fsSLO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson
 *   node scripts/build-country-outlines.ts ne_10m_admin_0_countries.geojson
 *
 * Simplified to ~1 km (Douglas–Peucker), islands below ~2 km² dropped: the outlines go into
 * every shield layer, so they are kept small. A road up to ~1 km from a border may get the
 * neutral shield, which is the fallback anyway. Borders between two of the countries are
 * simplified once for both (Natural Earth has the same points on both sides), so the outlines
 * neither overlap nor leave a gap: a road gets one country's shields, never two. Coasts (no
 * neighbour at all) are pushed out to sea by more than the simplification takes away, so
 * dams, coastal towns and islands stay inside.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Ring = [number, number][];
type Polygon = Ring[];

const COUNTRIES = { DE: "DEU", NL: "NLD", BE: "BEL", LU: "LUX" } as const;
/** The European parts only (the Netherlands' Caribbean islands are in the same feature). */
const EUROPE = { west: -10, east: 30, south: 35, north: 72 };
const TOLERANCE = 0.02;
const MIN_AREA = 0.0002;
/** How far coasts are pushed out (degrees): more than TOLERANCE, the most simplifying moves a line. */
const COAST_PUSH = 0.03;

function perpendicular(p: [number, number], a: [number, number], b: [number, number]): number {
  const [x, y] = p;
  const [x1, y1] = a;
  const [x2, y2] = b;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function simplify(points: Ring, tolerance: number): Ring {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop() as [number, number];
    let max = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = perpendicular(
        points[i] as [number, number],
        points[from] as [number, number],
        points[to] as [number, number],
      );
      if (d > max) {
        max = d;
        at = i;
      }
    }
    if (at >= 0 && max > tolerance) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function area(ring: Ring): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    sum += (xj - xi) * (yj + yi);
  }
  return Math.abs(sum / 2);
}

const round = (v: number) => Math.round(v * 1e3) / 1e3;
const key = ([x, y]: [number, number]) => `${x},${y}`;

/**
 * Simplifies a closed ring piece by piece: it is cut where the set of countries sharing its
 * points changes (a border begins or ends), and each piece is simplified in one direction
 * whichever ring it belongs to, so both sides of a border come out the same. Returns the
 * points and, per point, whether it lies inside a stretch of coast.
 */
function simplifyShared(ring: Ring, owners: Map<string, string>): { ring: Ring; coast: boolean[] } {
  const open = ring.slice(0, -1);
  const n = open.length;
  const owner = (i: number) => owners.get(key(open[((i % n) + n) % n] as [number, number])) ?? "";
  const cuts: number[] = [];
  for (let i = 0; i < n; i++)
    if (owner(i) !== owner(i - 1) || owner(i) !== owner(i + 1)) cuts.push(i);
  if (cuts.length === 0) {
    // an island: all coast, simplified more finely (Borkum would become a lopsided
    // quadrilateral); a tiny one that would simplify away keeps all its points
    const simplified = simplify(ring, TOLERANCE / 4);
    const simple = simplified.length >= 5 ? simplified : ring;
    return { ring: simple, coast: simple.map(() => !owner(0).includes(",")) };
  }
  const out: Ring = [];
  const coast: boolean[] = [];
  for (const [c, from] of cuts.entries()) {
    const to = cuts[(c + 1) % cuts.length] as number;
    const piece: Ring = [];
    for (let i = from; ; i = (i + 1) % n) {
      piece.push(open[i] as [number, number]);
      if (i === to && piece.length > 1) break;
    }
    // a piece's points all have the same owners, except its ends
    const inner = piece.length > 2 ? owner(from + 1) : "";
    const isCoast = inner !== "" && !inner.includes(",");
    // the same direction on both sides of a border
    const reversed = key(piece[0] as [number, number]) > key(piece.at(-1) as [number, number]);
    const simple = simplify(reversed ? piece.toReversed() : piece, TOLERANCE);
    const points = (reversed ? simple.toReversed() : simple).slice(0, -1);
    out.push(...points);
    // the first point is where the piece meets the one before: never moved
    coast.push(...points.map((_, i) => isCoast && i > 0));
  }
  out.push(out[0] as [number, number]);
  coast.push(coast[0] as boolean);
  return { ring: out, coast };
}

/**
 * Moves the coast points of a ring away from the land (`hole`: the land is outside), except
 * those near another of our countries (`near`), whose coast would be pushed into ours (in an
 * estuary like the Dollart).
 */
function pushOut(
  { ring, coast }: { ring: Ring; coast: boolean[] },
  hole: boolean,
  near: (point: [number, number]) => boolean,
): Ring {
  const open = ring.slice(0, -1);
  const n = open.length;
  // shoelace: > 0 for a ring drawn counter-clockwise
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = open[i] as [number, number];
    const [x2, y2] = open[(i + 1) % n] as [number, number];
    twice += x1 * y2 - x2 * y1;
  }
  // the right-hand normal points out of a counter-clockwise ring
  const sign = (twice > 0 ? 1 : -1) * (hole ? -1 : 1);
  const out = open.map((point, i) => {
    if (!coast[i] || near(point)) return point;
    const [px, py] = open[(i - 1 + n) % n] as [number, number];
    const [nx, ny] = open[(i + 1) % n] as [number, number];
    const normal = (ax: number, ay: number, bx: number, by: number): [number, number] => {
      const len = Math.hypot(bx - ax, by - ay) || 1;
      return [((by - ay) / len) * sign, (-(bx - ax) / len) * sign];
    };
    const [n1x, n1y] = normal(px, py, point[0], point[1]);
    const [n2x, n2y] = normal(point[0], point[1], nx, ny);
    const len = Math.hypot(n1x + n2x, n1y + n2y) || 1;
    return [
      point[0] + ((n1x + n2x) / len) * COAST_PUSH,
      point[1] + ((n1y + n2y) / len) * COAST_PUSH,
    ] as [number, number];
  });
  out.push(out[0] as [number, number]);
  return out;
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node scripts/build-country-outlines.ts ne_10m_admin_0_countries.geojson");
    process.exit(1);
  }
  const data = JSON.parse(readFileSync(file, "utf8")) as {
    features: {
      properties: Record<string, string>;
      geometry: { type: string; coordinates: unknown };
    }[];
  };
  const source: Record<string, Polygon[]> = {};
  for (const [code, iso3] of Object.entries(COUNTRIES)) {
    const feature = data.features.find((f) => f.properties.ADM0_A3 === iso3);
    if (!feature) throw new Error(`no ${iso3} in ${file}`);
    const polygons = (
      feature.geometry.type === "Polygon"
        ? [feature.geometry.coordinates]
        : feature.geometry.coordinates
    ) as Polygon[];
    source[code] = polygons
      .filter((polygon) => {
        const [x, y] = (polygon[0] as Ring)[0] as [number, number];
        return x > EUROPE.west && x < EUROPE.east && y > EUROPE.south && y < EUROPE.north;
      })
      .filter((polygon) => area(polygon[0] as Ring) >= MIN_AREA);
  }
  // which countries each point belongs to ("BE,NL" on their border, "DE,X" on the border
  // with a country not ours, "NL" alone on the coast)
  const sets = new Map<string, Set<string>>();
  const add = (point: [number, number], code: string) => {
    const k = key(point);
    sets.set(k, (sets.get(k) ?? new Set()).add(code));
  };
  for (const [code, polygons] of Object.entries(source))
    for (const point of polygons.flat(2)) add(point, code);
  const ours = new Set<string>(Object.values(COUNTRIES));
  for (const feature of data.features) {
    if (ours.has(feature.properties.ADM0_A3 ?? "")) continue;
    const coordinates = feature.geometry.coordinates as number[][][] | number[][][][];
    const rings = (
      feature.geometry.type === "Polygon" ? coordinates : coordinates.flat()
    ) as Ring[];
    for (const point of rings.flat()) if (sets.has(key(point))) add(point, "X");
  }
  const owners = new Map([...sets].map(([k, codes]) => [k, [...codes].sort().join(",")]));
  // a grid of our countries' points, for "another of ours is near"
  const CELL = 2 * COAST_PUSH;
  const cell = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  const grid = new Map<string, { code: string; point: [number, number] }[]>();
  for (const [code, polygons] of Object.entries(source))
    for (const point of polygons.flat(2)) {
      const c = cell(point[0], point[1]);
      grid.set(c, [...(grid.get(c) ?? []), { code, point }]);
    }
  const nearOther =
    (code: string) =>
    ([x, y]: [number, number]) => {
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const other of grid.get(cell(x + dx * CELL, y + dy * CELL)) ?? [])
            if (other.code !== code && Math.hypot(other.point[0] - x, other.point[1] - y) < CELL)
              return true;
      return false;
    };
  const out: Record<string, Polygon[]> = {};
  for (const [code, polygons] of Object.entries(source))
    out[code] = polygons
      .map((polygon) =>
        polygon.map((ring, r) =>
          pushOut(simplifyShared(ring, owners), r > 0, nearOther(code))
            .map(([x, y]) => [round(x), round(y)] as [number, number])
            // rounding can make neighbours equal
            .filter(
              (pt, i, all) => i === 0 || pt[0] !== all[i - 1]?.[0] || pt[1] !== all[i - 1]?.[1],
            ),
        ),
      )
      // an outline that simplified away takes its holes with it
      .filter((polygon) => (polygon[0] as Ring).length >= 4)
      .map((polygon) => polygon.filter((ring) => ring.length >= 4));
  const points = Object.values(out)
    .flat(2)
    .reduce((n, ring) => n + ring.length, 0);
  const body = Object.entries(out)
    .map(
      ([code, polygons]) =>
        `  ${code}: { type: "MultiPolygon", coordinates: ${JSON.stringify(polygons)} },`,
    )
    .join("\n");
  const target = new URL("../src/map/basemap/countries.ts", import.meta.url);
  writeFileSync(
    target,
    `/**
 * Simplified outlines of the countries whose road shields the style knows (shields.ts).
 * Generated by scripts/build-country-outlines.ts from Natural Earth (public domain); do not edit.
 */
export type Country = ${Object.keys(out)
      .map((c) => `"${c}"`)
      .join(" | ")};

export const COUNTRY_OUTLINES: Record<Country, { type: "MultiPolygon"; coordinates: number[][][][] }> = {
${body}
};
`,
  );
  console.log(`wrote ${target.pathname} (${points} points)`);
}
