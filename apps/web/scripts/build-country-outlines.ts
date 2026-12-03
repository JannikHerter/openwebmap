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
 * dams, coastal towns and islands stay inside. Then each country's polygons are merged
 * (polygon-clipping, only here): MapLibre's `within` wants a line inside one polygon, and a
 * road onto an island (Rügendamm, Zeelandbrug) runs through two.
 */
import { readFileSync, writeFileSync } from "node:fs";
import polygonClipping from "polygon-clipping";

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
  factor: number[],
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
    const push = COAST_PUSH * (factor[i] ?? 1);
    if (!coast[i] || push === 0 || near(point)) return point;
    const [px, py] = open[(i - 1 + n) % n] as [number, number];
    const [nx, ny] = open[(i + 1) % n] as [number, number];
    const normal = (ax: number, ay: number, bx: number, by: number): [number, number] => {
      const len = Math.hypot(bx - ax, by - ay) || 1;
      return [((by - ay) / len) * sign, (-(bx - ax) / len) * sign];
    };
    const [n1x, n1y] = normal(px, py, point[0], point[1]);
    const [n2x, n2y] = normal(point[0], point[1], nx, ny);
    const len = Math.hypot(n1x + n2x, n1y + n2y) || 1;
    return [point[0] + ((n1x + n2x) / len) * push, point[1] + ((n1y + n2y) / len) * push] as [
      number,
      number,
    ];
  });
  out.push(out[0] as [number, number]);
  return out;
}

/** Twice the signed area of the triangle a, b, c: > 0 if c is left of a→b. */
function orient(a: [number, number], b: [number, number], c: [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/**
 * Pairs of edges of a polygon that cross (ring and index of each edge's first point; closed
 * rings; neighbouring edges, which share a point, don't count).
 */
export function crossings(rings: Ring[]): { r: number; i: number; s: number; j: number }[] {
  const edges: { r: number; i: number; a: [number, number]; b: [number, number] }[] = [];
  rings.forEach((ring, r) => {
    for (let i = 0; i + 1 < ring.length; i++)
      edges.push({ r, i, a: ring[i] as [number, number], b: ring[i + 1] as [number, number] });
  });
  const out: { r: number; i: number; s: number; j: number }[] = [];
  for (let e = 0; e < edges.length; e++)
    for (let f = e + 1; f < edges.length; f++) {
      const p = edges[e] as (typeof edges)[number];
      const q = edges[f] as (typeof edges)[number];
      if (p.r === q.r) {
        const n = (rings[p.r] as Ring).length - 1;
        if (q.i === p.i + 1 || (p.i === 0 && q.i === n - 1)) continue;
      }
      if (
        Math.max(p.a[0], p.b[0]) < Math.min(q.a[0], q.b[0]) ||
        Math.max(q.a[0], q.b[0]) < Math.min(p.a[0], p.b[0]) ||
        Math.max(p.a[1], p.b[1]) < Math.min(q.a[1], q.b[1]) ||
        Math.max(q.a[1], q.b[1]) < Math.min(p.a[1], p.b[1])
      )
        continue;
      const o1 = orient(p.a, p.b, q.a);
      const o2 = orient(p.a, p.b, q.b);
      const o3 = orient(q.a, q.b, p.a);
      const o4 = orient(q.a, q.b, p.b);
      if (o1 * o2 < 0 && o3 * o4 < 0) out.push({ r: p.r, i: p.i, s: q.r, j: q.i });
    }
  return out;
}

/** Whether a point is inside a polygon (even-odd over all its rings, as MapLibre's `within`). */
function inside([x, y]: [number, number], polygon: Ring[]): boolean {
  let odd = false;
  for (const ring of polygon)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i] as [number, number];
      const [xj, yj] = ring[j] as [number, number];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    }
  return odd;
}

type Shared = { ring: Ring; coast: boolean[] };

/**
 * A simplified ring, rounded, without loops: simplifying a narrow inlet (the Warnow at
 * Rostock, the bodden at Zingst) can make its two shores cross. The few coast points between
 * the crossing edges are dropped, which closes the inlet: it is the country's water.
 */
function untangle({ ring, coast }: Shared): Shared {
  let open = ring.slice(0, -1).map(([x, y]) => [round(x), round(y)] as [number, number]);
  let flags = coast.slice(0, open.length);
  for (;;) {
    const crossing = crossings([[...open, open[0] as [number, number]]])[0];
    if (!crossing) return { ring: [...open, open[0] as [number, number]], coast: flags };
    const n = open.length;
    const { i, j } = crossing;
    // the loop between the two edges, or the rest of the ring if that is shorter
    const loop = Array.from({ length: j - i }, (_, k) => i + 1 + k);
    const rest = Array.from({ length: n - (j - i) }, (_, k) => (j + 1 + k) % n);
    const drop = new Set(loop.length <= rest.length ? loop : rest);
    if (drop.size > 8 || [...drop].some((k) => !flags[k]))
      throw new Error(`a ring crosses itself at ${open[i]}, not at a small inlet`);
    open = open.filter((_, k) => !drop.has(k));
    flags = flags.filter((_, k) => !drop.has(k));
  }
}

/**
 * A polygon with its coasts pushed out, rounded. Where the pushed rings would cross (the two
 * shores of an estuary narrower than two pushes: the Weser at Bremerhaven), the push of the
 * points at both edges is halved, until nothing crosses: MapLibre counts the folded parts as
 * outside, and roads crossing an edge as not within.
 */
function pushPolygon(
  polygon: Polygon,
  owners: Map<string, string>,
  near: (point: [number, number]) => boolean,
): Ring[] {
  const shared = polygon.map((ring) => untangle(simplifyShared(ring, owners)));
  const factors = shared.map(({ ring }) => ring.map(() => 1));
  for (let pass = 0; ; pass++) {
    const rings = shared.map((part, r) =>
      pushOut(part, r > 0, near, factors[r] as number[]).map(
        ([x, y]) => [round(x), round(y)] as [number, number],
      ),
    );
    const bad = crossings(rings);
    if (bad.length === 0) return rings;
    if (pass === 8) throw new Error(`pushed rings still cross at ${rings[bad[0]?.r ?? 0]?.[0]}`);
    for (const { r, i, s, j } of bad)
      for (const [ring, k] of [
        [r, i],
        [r, i + 1],
        [s, j],
        [s, j + 1],
      ] as const) {
        const f = factors[ring] as number[];
        const at = k % (f.length - 1);
        // after a few halvings no push at all: the untangled outline doesn't cross
        f[at] = pass >= 5 ? 0 : (f[at] as number) / 2;
      }
  }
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
        pushPolygon(polygon, owners, nearOther(code)).map((ring) =>
          // rounding can make neighbours equal
          ring.filter(
            (pt, i, all) => i === 0 || pt[0] !== all[i - 1]?.[0] || pt[1] !== all[i - 1]?.[1],
          ),
        ),
      )
      // an outline that simplified away takes its holes with it
      .filter((polygon) => (polygon[0] as Ring).length >= 4)
      .map((polygon) => polygon.filter((ring) => ring.length >= 4));
  // islands whose pushed coast reaches the mainland (or each other) become one polygon. The
  // water left between them (the Strelasund at Rügen) would be a hole, which counts as
  // outside, so only holes with another of our countries in them stay (Baarle-Hertog).
  const pointsOf = (code: string) =>
    new Set(
      Object.entries(out)
        .filter(([other]) => other !== code)
        .flatMap(([, polygons]) => polygons.flat(2).map(key)),
    );
  for (const [code, polygons] of Object.entries(out)) {
    const [first, ...rest] = polygons;
    if (!first) continue;
    const others = pointsOf(code);
    out[code] = polygonClipping
      .union(first, ...rest)
      .map((polygon) =>
        polygon
          .map((ring) =>
            ring
              .map(([x, y]) => [round(x), round(y)] as [number, number])
              .filter(
                (pt, i, all) => i === 0 || pt[0] !== all[i - 1]?.[0] || pt[1] !== all[i - 1]?.[1],
              ),
          )
          .filter((ring, r) => r === 0 || ring.some((point) => others.has(key(point)))),
      );
    for (const polygon of out[code] ?? [])
      if (crossings(polygon).length > 0)
        throw new Error(`${code}: the merged outline crosses itself at ${polygon[0]?.[0]}`);
  }
  // pushing must not lose land: every grid point inside a simplified, unpushed outline is
  // still inside its country
  for (const [code, polygons] of Object.entries(source))
    for (const polygon of polygons) {
      const unpushed = polygon.map((ring) => untangle(simplifyShared(ring, owners)).ring);
      const xs = (unpushed[0] as Ring).map((p) => p[0]);
      const ys = (unpushed[0] as Ring).map((p) => p[1]);
      for (let x = Math.min(...xs); x < Math.max(...xs); x += 0.01)
        for (let y = Math.min(...ys); y < Math.max(...ys); y += 0.01)
          if (
            inside([x, y], unpushed) &&
            !(out[code] ?? []).some((pushed) => inside([x, y], pushed))
          )
            throw new Error(`${code}: ${x.toFixed(3)},${y.toFixed(3)} fell out of the outline`);
    }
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
