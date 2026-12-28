/**
 * Makes src/first/overview.mvt: what the page shows before anything else has loaded. The basemap's
 * tiles of the view the app opens with (config: `DEFAULT_VIEW`), without what isn't visible there:
 * lines and outlines simplified to about a pixel, names only where they fit.
 *
 *   node scripts/first-map.ts [https://openwebmap.org]
 *
 * Run it after a change of the default view, the region, or what the style shows at zoom 5 to 7.
 * An older file is no problem otherwise: the app's own map replaces it a few seconds later.
 */
import { writeFileSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
import { PMTiles } from "pmtiles";
import { evaluate, type Props, propsRead, type Value } from "../src/first/expression.ts";
import { firstStyle } from "../src/first/style.ts";
import { readTile } from "../src/first/tile.ts";
import { LANGUAGES } from "../src/lib/languages.ts";

const upstream = process.argv[2] ?? "https://openwebmap.org";
/** The tiles' zoom, and the one tile above them that holds them all. */
const Z = 5;
const PARENT = { z: 3, x: 4, y: 2 };
const TILES = 2 ** (Z - PARENT.z);
/** In tiles of zoom 5: a phone's screen around [8.6, 51.3] at 5.6, and some room to move. */
const AREA = { left: 16.23, top: 9.81, right: 17.3, bottom: 11.53 };
/** What is on the screen at first. The rest may be coarser. */
const SCREEN = { left: 16.5, top: 10.1, right: 17.03, bottom: 11.25 };
/** Units of the result in one of the tiles: a unit is 0.6 px of a phone at zoom 5.6. */
const UNITS = 2048;
const COARSE = new Set(["landcover"]);

type Point = [number, number];

function simplify(points: Point[], tolerance: number): Point[] {
  const keep = new Set([0, points.length - 1]);
  const open: Point[] = [[0, points.length - 1]];
  for (let next = open.pop(); next; next = open.pop()) {
    const [a, b] = next;
    const [ax, ay] = points[a] as Point;
    const [bx, by] = points[b] as Point;
    const length = (bx - ax) ** 2 + (by - ay) ** 2;
    let far = tolerance ** 2;
    let at = 0;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = points[i] as Point;
      const t = length
        ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length))
        : 0;
      const d = (x - ax - t * (bx - ax)) ** 2 + (y - ay - t * (by - ay)) ** 2;
      if (d > far) [far, at] = [d, i];
    }
    if (!at) continue;
    keep.add(at);
    open.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep.has(i));
}

/** The part of a ring on the inner side of one edge of the area (Sutherland–Hodgman). */
function clipRing(ring: Point[], axis: 0 | 1, limit: number, sign: 1 | -1): Point[] {
  const inside = (p: Point) => (p[axis] - limit) * sign >= 0;
  return ring.flatMap((p, i) => {
    const before = ring.at(i - 1) as Point;
    const out: Point[] = [];
    if (inside(p) !== inside(before)) {
      const t = (limit - before[axis]) / (p[axis] - before[axis]);
      out.push([before[0] + (p[0] - before[0]) * t, before[1] + (p[1] - before[1]) * t]);
    }
    if (inside(p)) out.push(p);
    return out;
  });
}
/** The pieces of a line inside a box: the tiles repeat a little of their neighbours. */
function clipLine(line: Point[], [left, top, right, bottom]: number[]): Point[][] {
  const pieces: Point[][] = [];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1] as Point;
    const [bx, by] = line[i] as Point;
    let [from, to] = [0, 1];
    for (const [d, room] of [
      [ax - bx, ax - (left as number)],
      [bx - ax, (right as number) - ax],
      [ay - by, ay - (top as number)],
      [by - ay, (bottom as number) - ay],
    ] as const) {
      if (d < 0) from = Math.max(from, room / d);
      else if (d > 0) to = Math.min(to, room / d);
      else if (room < 0) to = -1;
    }
    if (from >= to) continue;
    const at = (t: number): Point => [ax + (bx - ax) * t, ay + (by - ay) * t];
    if (from > 0 || !pieces.length || i === 1) pieces.push([at(from)]);
    pieces.at(-1)?.push(at(to));
  }
  return pieces;
}
const area = (ring: Point[]) =>
  ring.reduce((sum, [x, y], i) => {
    const [px, py] = ring.at(i - 1) as Point;
    return sum + px * y - x * py;
  }, 0) / 2;

const layers = firstStyle(false).filter((l) => l.from);
/** Visible somewhere between these zooms, as the map would draw it from this tile. */
const ZOOMS = [5.2, 5.6, 6];
const visible = (f: { type: number; props: Props }, from: string) =>
  layers.some(
    (l) =>
      l.from === from &&
      (l.type !== "symbol") === f.type > 1 &&
      (l.type !== "fill" || f.type === 3) &&
      (!l.filter || evaluate(l.filter, Z, f)) &&
      ZOOMS.some(
        (z) =>
          (l.minzoom ?? 0) <= z &&
          evaluate(l.look["fill-opacity"] ?? l.look["line-opacity"] ?? 1, z, f) !== 0 &&
          evaluate(l.look["line-width"] ?? 1, z, f) !== 0,
      ),
  );

const archive = new PMTiles(`${upstream}/tiles/basemap.pmtiles`);
/** layer → properties → rings, lines or a point, in tiles of zoom 5 */
const found = new Map<string, Map<string, { type: number; props: Props; parts: Point[][] }>>();
for (let x = Math.floor(AREA.left); x < AREA.right; x++)
  for (let y = Math.floor(AREA.top); y < AREA.bottom; y++) {
    const tile = await archive.getZxy(Z, x, y);
    if (!tile) continue;
    for (const [name, layer] of readTile(new Uint8Array(tile.data))) {
      const used = layers.filter((l) => l.from === name);
      const read = new Set(
        used.flatMap((l) => [...propsRead([l.filter, ...Object.values(l.look)])]),
      );
      for (const f of layer.features) {
        if (!visible(f, name)) continue;
        const props: Props = {};
        for (const key of read) if (f.props[key] !== undefined) props[key] = f.props[key] as Value;
        if (name === "places") {
          props.name = f.props.name as Value;
          if (f.props.script) props.script = f.props.script;
          for (const { id } of LANGUAGES) {
            const local = f.props[`name:${id}`];
            if (local && local !== props.name) props[`name:${id}`] = local;
          }
        }
        const parts: Point[][] = [];
        const add = (px: number, py: number) =>
          parts.at(-1)?.push([x + px / layer.extent, y + py / layer.extent]);
        f.draw({
          moveTo(px, py) {
            parts.push([]);
            add(px, py);
          },
          lineTo: add,
          closePath() {},
        });
        const key = JSON.stringify(props);
        const into = found.get(name) ?? new Map();
        found.set(name, into);
        const same = into.get(key) ?? { type: f.type, props, parts: [] };
        into.set(key, same);
        if (f.type === 2)
          same.parts.push(...parts.flatMap((part) => clipLine(part, [x, y, x + 1, y + 1])));
        else same.parts.push(...parts);
      }
    }
  }

// Names: the most important first, and only where there is room for them at zoom 6
const places = found.get("places");
if (places) {
  const PX = 512 * 2;
  const kept: Point[] = [];
  const order = (p: Props) => Number(p.sort_key ?? p.min_zoom ?? 0);
  const sorted = [...places].sort(
    ([, a], [, b]) =>
      Number(b.props.kind === "country") - Number(a.props.kind === "country") ||
      order(a.props) - order(b.props),
  );
  for (const [key, { parts, props }] of sorted) {
    const [x, y] = (parts[0] as Point[])[0] as Point;
    const near = kept.some(([a, b]) => Math.abs(a - x) * PX < 76 && Math.abs(b - y) * PX < 30);
    const outside = x < AREA.left || x > AREA.right || y < AREA.top || y > AREA.bottom;
    if (outside || (near && props.kind !== "country")) places.delete(key);
    else kept.push([x, y]);
  }
}

// --- written as a vector tile -------------------------------------------------------------------
const varint = (n: number): number[] =>
  n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))];
const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
const field = (id: number, bytes: number[]) => [
  ...varint(id * 8 + 2),
  ...varint(bytes.length),
  ...bytes,
];
const utf8 = (s: string) => [...new TextEncoder().encode(s)];

const out: number[] = [];
let vertices = 0;
for (const layer of layers) {
  const name = layer.from as string;
  const features = found.get(name);
  if (!features) continue;
  found.delete(name);
  const units = COARSE.has(name) ? UNITS / 2 : UNITS;
  const keys: string[] = [];
  const values: Value[] = [];
  const index = <T>(list: T[], item: T) => {
    const at = list.indexOf(item);
    return at >= 0 ? at : list.push(item) - 1;
  };
  const body: number[] = [];
  for (const { type, props, parts } of features.values()) {
    const geometry: number[] = [];
    let [cx, cy] = [0, 0];
    const go = ([x, y]: Point) => {
      geometry.push(...varint(zigzag(x - cx)), ...varint(zigzag(y - cy)));
      [cx, cy] = [x, y];
    };
    for (const part of parts) {
      let points = part;
      if (type === 3) {
        points = clipRing(points, 0, AREA.left, 1);
        points = clipRing(points, 0, AREA.right, -1);
        points = clipRing(points, 1, AREA.top, 1);
        points = clipRing(points, 1, AREA.bottom, -1);
      }
      const inside = ([x, y]: Point) =>
        x > AREA.left && x < AREA.right && y > AREA.top && y < AREA.bottom;
      if (!points.some(inside)) continue;
      points = points.map(([x, y]) => [
        (x - PARENT.x * TILES) * units,
        (y - PARENT.y * TILES) * units,
      ]);
      const seen = part.some(
        ([x, y]) => x > SCREEN.left && x < SCREEN.right && y > SCREEN.top && y < SCREEN.bottom,
      );
      const tolerance = (COARSE.has(name) ? 1.6 : 1.3) * (seen ? 1 : 2);
      if (type === 3) {
        if (Math.abs(area(points)) < (COARSE.has(name) ? 40 : 12)) continue;
        // a ring begins and ends at the same point: simplify its halves
        const half = points.length >> 1;
        points = [
          ...simplify(points.slice(0, half + 1), tolerance).slice(0, -1),
          ...simplify([...points.slice(half), points[0] as Point], tolerance).slice(0, -1),
        ];
      } else if (type === 2) points = simplify(points, tolerance);
      points = points
        .map(([x, y]): Point => [Math.round(x), Math.round(y)])
        .filter(([x, y], i, all) => !i || x !== all[i - 1]?.[0] || y !== all[i - 1]?.[1]);
      if (points.length < type) continue;
      vertices += points.length;
      geometry.push(...varint(1 * 8 + 1));
      go(points[0] as Point);
      if (points.length > 1) geometry.push(...varint((points.length - 1) * 8 + 2));
      for (const p of points.slice(1)) go(p);
      if (type === 3) geometry.push(15);
    }
    if (!geometry.length) continue;
    const tags = Object.entries(props).flatMap(([k, v]) => [
      ...varint(index(keys, k)),
      ...varint(index(values, v)),
    ]);
    const feature = [...field(2, tags), 3 * 8, type];
    // (not `...`: a list this long doesn't fit on the stack)
    const whole = feature.concat(varint(4 * 8 + 2), varint(geometry.length), geometry);
    for (const part of [varint(2 * 8 + 2), varint(whole.length), whole])
      for (const b of part) body.push(b);
  }
  const head = [...field(1, utf8(name)), 15 * 8, 2, 5 * 8, ...varint(units * TILES)];
  const tail = [
    ...keys.flatMap((k) => field(3, utf8(k))),
    ...values.flatMap((v) =>
      field(
        4,
        typeof v === "string"
          ? field(1, utf8(v))
          : typeof v === "boolean"
            ? [7 * 8, Number(v)]
            : Number.isInteger(v) && v >= 0
              ? [5 * 8, ...varint(v)]
              : [3 * 8 + 1, ...new Uint8Array(new Float64Array([v]).buffer)],
      ),
    ),
  ];
  const whole = head.concat(body, tail);
  console.log(
    name,
    features.size,
    "features",
    brotliCompressSync(Buffer.from(whole)).length,
    "bytes",
  );
  for (const part of [varint(3 * 8 + 2), varint(whole.length), whole])
    for (const b of part) out.push(b);
}
const file = Buffer.from(out);
writeFileSync(new URL("../src/first/overview.mvt", import.meta.url), file);
console.log(
  `${vertices} points, ${file.length} bytes, ${brotliCompressSync(file).length} compressed`,
);
