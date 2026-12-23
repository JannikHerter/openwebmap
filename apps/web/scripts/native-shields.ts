/**
 * The road shields the Android app draws without shields.pmtiles: in a download, offline from
 * its tile cache, or from a server that has none. It works them out on the phone, from the
 * basemap's roads, with the same expressions the tiles are built from (shields.ts, one row per
 * country in shield-table.ts).
 *
 * All of Europe would be megabytes of expressions, parsed by every tile worker. So the app gets
 * a template (`local-shields.json`) and fills it in for the few countries it needs
 * (ShieldTemplate.kt, at most four): the layers once per way to show E numbers, with
 * placeholders for what a country changes, and per country those parts and its outline.
 * `fillShieldTemplate` does the same here, for the tests and the size budget.
 *
 * MapLibre's `within` is the country check: the middle of a road can't be asked in a style, so a
 * road across a border gets the neutral shield. The outlines are the borders of
 * packages/shared/src/borders.ts, simplified to ~2 km (they are parsed with the style, and each
 * road near a border is tested against every edge).
 */
import type { FilterSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import { BORDER_LINES, BORDERS } from "../../../packages/shared/src/borders.ts";
import { decodePolyline } from "../../../packages/shared/src/polyline.ts";
import { SHIELD_TABLE } from "../src/map/basemap/shield-table.ts";
import { NEUTRAL, rowParts, type ShieldRow, shieldLayers } from "../src/map/basemap/shields.ts";
import { SHIELD_TILES_SOURCE } from "../src/map/style.ts";

type Point = [number, number];
/** [west, south, east, north] */
type Box = [number, number, number, number];
/** Closed. */
type Ring = Point[];

/** Where a country's parts go in the template's layers, as JSON strings; `COUNTRY` in the ids. */
const CODES = "owm:codes";
const TEXT_COLOR = "owm:text-color";
const IMAGE = "owm:image";
const WITHIN = "owm:within";
const ELSEWHERE = "owm:elsewhere";
const COUNTRY = "owm:country";

export interface ShieldTemplate {
  /** The three slots of a country, by how it shows E numbers (`ShieldRow.e`, "" for none given). */
  layers: Record<string, unknown[]>;
  /** The neutral shield, outside the countries filled in. */
  neutral: unknown;
  countries: Record<
    string,
    { e: string; codes: unknown; textColor: unknown; image: unknown; within: unknown }
  >;
}

const DEG = Math.PI / 180;
/** How far a simplified border may be off (degrees of latitude, ~2 km). */
const TOLERANCE = 0.018;
/** Rectangles per country: each costs MapLibre five more vertices per road. */
const INNER = 6;
/** How far a rectangle stays inside the outline (degrees). */
const MARGIN = 0.02;

const distance = (p: Point, a: Point, b: Point, kx: number): number => {
  const [px, py] = [(p[0] - a[0]) * kx, p[1] - a[1]];
  const [dx, dy] = [(b[0] - a[0]) * kx, b[1] - a[1]];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / length));
  return Math.hypot(px - t * dx, py - t * dy);
};

/** Douglas–Peucker; the ends stay, so lines that met still meet. */
function simplify(line: Point[], tolerance: number): Point[] {
  const first = line[0] as Point;
  const last = line.at(-1) as Point;
  const kx = Math.cos(first[1] * DEG);
  let far = 0;
  let at = 0;
  for (let i = 1; i < line.length - 1; i++) {
    const d = distance(line[i] as Point, first, last, kx);
    if (d > far) [far, at] = [d, i];
  }
  // a closed line needs a point besides its ends
  if (at === 0 || far <= tolerance) return [first, last];
  return [
    ...simplify(line.slice(0, at + 1), tolerance).slice(0, -1),
    ...simplify(line.slice(at), tolerance),
  ];
}

const same = (a: Point | undefined, b: Point | undefined) =>
  a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];

/** Border lines put together into closed rings. */
function toRings(lines: Point[][]): Ring[] {
  const left = new Set(lines);
  const rings: Ring[] = [];
  for (const start of left) {
    left.delete(start);
    const ring = [...start];
    while (!same(ring[0], ring.at(-1))) {
      const end = ring.at(-1);
      const next = [...left].find((l) => same(l[0], end) || same(l.at(-1), end));
      if (!next) throw new Error(`a border ends at ${end}`);
      left.delete(next);
      ring.push(...(same(next[0], end) ? next : next.toReversed()).slice(1));
    }
    rings.push(ring);
  }
  return rings;
}

const side = (a: Point, b: Point, c: Point) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** The lines with edges that cross another one's, or their own. */
function crossing(lines: Point[][]): Set<number> {
  const edges = lines
    .flatMap((line, of) => line.slice(1).map((b, i) => ({ of, a: line[i] as Point, b })))
    .map((e) => ({ ...e, west: Math.min(e.a[0], e.b[0]), east: Math.max(e.a[0], e.b[0]) }))
    .sort((p, q) => p.west - q.west);
  const out = new Set<number>();
  for (const [i, p] of edges.entries())
    for (let j = i + 1; j < edges.length; j++) {
      const q = edges[j] as (typeof edges)[number];
      if (q.west > p.east) break;
      if (
        side(p.a, p.b, q.a) * side(p.a, p.b, q.b) < 0 &&
        side(q.a, q.b, p.a) * side(q.a, q.b, p.b) < 0
      ) {
        out.add(p.of);
        out.add(q.of);
      }
    }
  return out;
}

/** Where the rings cross a latitude. */
function crossingsAt(y: number, rings: Ring[]): number[] {
  const out: number[] = [];
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1] as Point;
      const [x2, y2] = ring[i] as Point;
      if (y1 > y !== y2 > y) out.push(((x2 - x1) * (y - y1)) / (y2 - y1) + x1);
    }
  return out;
}

/** Whether a point is inside (even-odd over all rings: a hole is outside). */
const inside = ([x, y]: Point, rings: Ring[]): boolean =>
  crossingsAt(y, rings).filter((at) => x < at).length % 2 === 1;

/** GeoJSON polygons: each ring inside an odd number of others is a hole of the one around it. */
function toPolygons(rings: Ring[]): Ring[][] {
  const around = (ring: Ring) => {
    const [a, b] = ring as [Point, Point];
    const p: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return rings.filter((other) => other !== ring && inside(p, [other]));
  };
  const nested = rings.map((ring) => ({ ring, outer: around(ring) }));
  return nested
    .filter(({ outer }) => outer.length % 2 === 0)
    .map(({ ring, outer }) => [
      ring,
      ...nested
        .filter((hole) => hole.outer.length === outer.length + 1 && hole.outer.includes(ring))
        .map((hole) => hole.ring),
    ]);
}

/** Each country's rings, the borders between two countries the same on both sides. */
function outlines(countries: string[]): Record<string, Ring[]> {
  const lines = BORDER_LINES.flatMap((text) => text.split(" ")).map((text) =>
    text.startsWith("5") ? decodePolyline(text.slice(1), 5) : decodePolyline(text, 3),
  ) as Point[][];
  const of = Object.fromEntries(
    countries.map((code) => [
      code,
      (BORDERS[code] ?? "").split(",").flatMap((run) => {
        const [from = 0, to = from] = run.split("-").map(Number);
        return Array.from({ length: to - from + 1 }, (_, i) => from + i);
      }),
    ]),
  );
  // Where a country's simplified borders cross (MapLibre's `within` counts a fold as outside),
  // keep more of them. Both sides of a border change together. The old railway between Belgium
  // and Germany (Vennbahn) keeps crossing by a few metres.
  const simple = new Map(
    Object.values(of)
      .flat()
      .map((i) => [i, simplify(lines[i] as Point[], TOLERANCE)]),
  );
  for (let tolerance = TOLERANCE / 2; tolerance > 1e-4; tolerance /= 2) {
    const bad = new Set(
      Object.values(of).flatMap((own) =>
        [...crossing(own.map((i) => simple.get(i) as Point[]))].map((b) => own[b] as number),
      ),
    );
    if (bad.size === 0) break;
    for (const i of bad) simple.set(i, simplify(lines[i] as Point[], tolerance));
  }
  return Object.fromEntries(
    countries.map((code) => [
      code,
      toRings((of[code] as number[]).map((i) => simple.get(i) as Point[]))
        // an enclave smaller than the tolerance has nothing left
        .filter((ring) => ring.length >= 4),
    ]),
  );
}

function boundsOf(points: Point[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The largest rectangle of true cells (histogram method): [row, column, rows, columns]. */
function largest(grid: boolean[][]): [number, number, number, number] {
  const cols = grid[0]?.length ?? 0;
  const heights = new Array<number>(cols).fill(0);
  let best: [number, number, number, number] = [0, 0, 0, 0];
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < cols; c++) heights[c] = grid[r]?.[c] ? (heights[c] as number) + 1 : 0;
    const stack: number[] = [];
    for (let c = 0; c <= cols; c++) {
      const h = c === cols ? 0 : (heights[c] as number);
      while (stack.length && (heights[stack.at(-1) as number] as number) >= h) {
        const height = heights[stack.pop() as number] as number;
        const left = stack.length ? (stack.at(-1) as number) + 1 : 0;
        if (height * (c - left) > best[2] * best[3])
          best = [r - height + 1, left, height, c - left];
      }
      stack.push(c);
    }
  }
  return best;
}

/** A few large rectangles well inside the outline. */
function innerBoxes(rings: Ring[]): Box[] {
  const [west, south, east, north] = boundsOf(rings.flat());
  const cell = Math.max(0.02, Math.max(east - west, north - south) / 100);
  const cols = Math.ceil((east - west) / cell);
  const rows = Math.ceil((north - south) / cell);
  const x = (c: number) => west + (c + 0.5) * cell;
  const y = (r: number) => south + (r + 0.5) * cell;
  const grid = Array.from({ length: rows }, (_, r) => {
    const cuts = crossingsAt(y(r), rings);
    return Array.from({ length: cols }, (_, c) => cuts.filter((at) => x(c) < at).length % 2 === 1);
  });
  // the cells an edge comes near are out
  const near = (cell * Math.SQRT2) / 2 + MARGIN;
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1] as Point, ring[i] as Point];
      const [w, s, e, n] = boundsOf([a, b]);
      for (let r = Math.max(0, Math.floor((s - near - south) / cell)); r < rows; r++) {
        if (y(r) > n + near) break;
        for (let c = Math.max(0, Math.floor((w - near - west) / cell)); c < cols; c++) {
          if (x(c) > e + near) break;
          if (distance([x(c), y(r)], a, b, 1) <= near) (grid[r] as boolean[])[c] = false;
        }
      }
    }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const out: Box[] = [];
  while (out.length < INNER) {
    const [r, c, h, w] = largest(grid);
    if (!h || !w) break;
    for (let i = r; i < r + h; i++) (grid[i] as boolean[]).fill(false, c, c + w);
    out.push([
      round(west + c * cell),
      round(south + r * cell),
      round(west + (c + w) * cell),
      round(south + (r + h) * cell),
    ]);
  }
  return out;
}

const within = (polygons: Ring[][]) => ["within", { type: "MultiPolygon", coordinates: polygons }];
const rectangle = ([w, s, e, n]: Box): Ring[] => [
  [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ],
];

/**
 * Whether a road is in the country (wholly: MapLibre's `within` for lines). The outline is the
 * answer, but asking it is slow: MapLibre reprojects all its vertices and tests every road
 * segment against every edge, for each road of each tile in each shield layer. So the bounding
 * box says no first, and a few rectangles inside the outline say yes; only roads near a border
 * get to the outline.
 */
function withinCountry(rings: Ring[]): unknown {
  const rounded = rings.map((ring) =>
    ring.map(([x, y]): Point => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]),
  );
  const [w, s, e, n] = boundsOf(rounded.flat());
  const inner = innerBoxes(rounded);
  return [
    "all",
    within([
      rectangle(
        [w - 0.01, s - 0.01, e + 0.01, n + 0.01].map((v) => Math.round(v * 1000) / 1000) as Box,
      ),
    ]),
    ["any", ...(inner.length ? [within(inner.map(rectangle))] : []), within(toPolygons(rounded))],
  ];
}

/** A layer whose last filter is the placeholder. */
const withFilter = (layer: LayerSpecification, placeholder: string) => ({
  ...layer,
  filter: [...((layer as { filter?: FilterSpecification }).filter as unknown[]), placeholder],
  maxzoom: 24,
});

/** `native` is what the export does to every expression (export-native-style.ts). */
export function shieldTemplate(source: string, native: <T>(value: T) => T): ShieldTemplate {
  const rings = outlines(Object.keys(SHIELD_TABLE));
  const layers: ShieldTemplate["layers"] = {};
  const countries: ShieldTemplate["countries"] = {};
  const shared = new Map<ShieldRow, ReturnType<typeof rowParts>>();
  for (const [code, own] of Object.entries(rings)) {
    // the Vatican is smaller than the tolerance: part of Italy
    if (own.length === 0) continue;
    const row = SHIELD_TABLE[code] as ShieldRow;
    const e = row.e ?? "";
    const parts = shared.get(row) ?? native(rowParts(row));
    shared.set(row, parts);
    layers[e] ??= native(shieldLayers(source, row, `roads_shields_${COUNTRY}`)).map((layer) =>
      JSON.parse(
        JSON.stringify(withFilter(layer, WITHIN))
          .replaceAll(JSON.stringify(parts.codes), JSON.stringify(CODES))
          .replaceAll(JSON.stringify(parts.textColor), JSON.stringify(TEXT_COLOR))
          .replaceAll(JSON.stringify(parts.image), JSON.stringify(IMAGE)),
      ),
    );
    countries[code] = { e, ...parts, within: withinCountry(own) };
  }
  const [neutral] = native(shieldLayers(source, NEUTRAL));
  return {
    layers,
    neutral: withFilter(neutral as LayerSpecification, ELSEWHERE),
    countries,
  };
}

/** How many countries the app fills in at most (Kotlin: `SHIELD_SEATS`). */
export const SHIELD_SEATS = 4;

/** The layers for these countries, neutral shields everywhere else (Kotlin: ShieldTemplate.kt). */
export function fillShieldTemplate(
  template: ShieldTemplate,
  countries: string[],
): LayerSpecification[] {
  const json = JSON.stringify;
  const filled = countries.flatMap((code) => {
    const c = template.countries[code] as ShieldTemplate["countries"][string];
    return JSON.parse(
      json(template.layers[c.e])
        .replaceAll(COUNTRY, code)
        .replaceAll(json(CODES), () => json(c.codes))
        .replaceAll(json(TEXT_COLOR), () => json(c.textColor))
        .replaceAll(json(IMAGE), () => json(c.image))
        .replaceAll(json(WITHIN), () => json(c.within)),
    );
  });
  const anywhere = ["any", ...countries.map((code) => template.countries[code]?.within)];
  const neutral = json(template.neutral).replaceAll(json(ELSEWHERE), () => json(["!", anywhere]));
  return [...filled, JSON.parse(neutral)];
}

/** A style with those layers in place of the ones that read the shields' own tiles. */
export function withLocalShields(
  style: StyleSpecification,
  shields: LayerSpecification[],
): StyleSpecification {
  const tiled = (layer: LayerSpecification) =>
    "source" in layer && layer.source === SHIELD_TILES_SOURCE;
  const last = style.layers.findLastIndex(tiled);
  const { [SHIELD_TILES_SOURCE]: _, ...sources } = style.sources;
  const layers = [...style.layers.slice(0, last), ...shields, ...style.layers.slice(last)];
  return { ...style, sources, layers: layers.filter((layer) => !tiled(layer)) };
}
