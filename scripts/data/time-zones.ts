/**
 * Regenerate the time zone borders of the web app, the services and the Android app from
 * timezone-boundary-builder (ODbL, © OpenStreetMap contributors), the source of Valhalla's
 * timezones.sqlite. Only needed when a zone's border or rules change. Use the release that
 * Valhalla's valhalla_build_timezones names, so that apps and router agree:
 *
 *   curl -LO https://github.com/evansiroky/timezone-boundary-builder/releases/download/2026f/timezones-now.geojson.zip
 *   node --max-old-space-size=3000 scripts/data/time-zones.ts timezones-now.geojson.zip
 *   pnpm fix
 *
 * "now": countries whose clocks agree from now on are one zone. So only the borders where the
 * clock really changes are left, a line each, with the zone on its left and on its right.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "../../packages/shared/src/index.ts";
import { encodePolyline } from "../../packages/shared/src/polyline.ts";
import { REGION_TIME_ZONE } from "../../packages/shared/src/week.ts";
import { BORDER_STEPS, zoneLookup } from "../../packages/shared/src/zone.ts";

/** Europe with its islands: Iceland and the Azores to the Caucasus, the Canaries to the North Cape. */
export const BOX = { west: -32, south: 27, east: 48, north: 72 } as const;
/** How far a simplified line may be off (m), on top of the rounding to 1/BORDER_STEPS degree. */
const LAND_M = 60;
/** At sea (the edge of the territorial waters), and where no zone of our countries is on either side. */
const SEA_M = 2000;

export type Zones = {
  features: {
    properties: { tzid: string };
    geometry:
      | { type: "MultiPolygon"; coordinates: Position[][][] }
      | { type: "Polygon"; coordinates: Position[][] };
  }[];
};
export type Line = { left: string; right: string; points: Position[] };

const key = ([x, y]: Position) => `${x.toFixed(6)},${y.toFixed(6)}`;

/** Twice the signed area: positive when the ring runs anticlockwise. */
function area(ring: Position[]): number {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1] as Position;
    const [x2, y2] = ring[i] as Position;
    sum += x1 * y2 - x2 * y1;
  }
  return sum;
}

/** The lines where the zones meet each other or the sea: neighbours share their vertices. */
export function borderLines(zones: Zones): Line[] {
  type Edge = { a: Position; b: Position; left: string; right: string; used?: boolean };
  const edges = new Map<string, Edge>();
  for (const { properties, geometry } of zones.features) {
    const zone = properties.tzid;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const rings of polygons)
      rings.forEach((given, i) => {
        // the zone on the left of every ring: outlines anticlockwise, holes clockwise
        const ring = area(given) > 0 === (i === 0) ? given : given.toReversed();
        for (let j = 1; j < ring.length; j++) {
          const a = ring[j - 1] as Position;
          const b = ring[j] as Position;
          if (Math.max(a[0], b[0]) < BOX.west || Math.min(a[0], b[0]) > BOX.east) continue;
          if (Math.max(a[1], b[1]) < BOX.south || Math.min(a[1], b[1]) > BOX.north) continue;
          const [ka, kb] = [key(a), key(b)];
          if (ka === kb) continue;
          const forward = ka < kb;
          const id = forward ? `${ka} ${kb}` : `${kb} ${ka}`;
          let edge = edges.get(id);
          if (!edge) {
            edge = { a: forward ? a : b, b: forward ? b : a, left: "", right: "" };
            edges.set(id, edge);
          }
          // where two zones claim the same ground, the first one has it
          if (forward) edge.left ||= zone;
          else edge.right ||= zone;
        }
      });
  }

  const at = new Map<string, Edge[]>();
  const real = [...edges.values()].filter((e) => e.left !== e.right);
  for (const edge of real)
    for (const end of [key(edge.a), key(edge.b)]) {
      const list = at.get(end);
      if (list) list.push(edge);
      else at.set(end, [edge]);
    }
  /** The edge that carries on from `end`, unless a third line meets there. */
  const next = (end: Position, left: string, right: string, ahead: boolean) => {
    const here = key(end);
    const list = at.get(here) ?? [];
    if (list.length !== 2) return;
    const edge = list.find((e) => {
      if (e.used) return false;
      const same = (key(e.a) === here) === ahead;
      return same ? e.left === left && e.right === right : e.left === right && e.right === left;
    });
    if (!edge) return;
    edge.used = true;
    return key(edge.a) === here ? edge.b : edge.a;
  };
  const lines: Line[] = [];
  for (const edge of real) {
    if (edge.used) continue;
    edge.used = true;
    const { left, right } = edge;
    const ahead = [edge.b];
    const behind = [edge.a];
    for (let p = next(edge.b, left, right, true); p; p = next(p, left, right, true)) ahead.push(p);
    for (let p = next(edge.a, left, right, false); p; p = next(p, left, right, false))
      behind.push(p);
    lines.push({ left, right, points: [...behind.reverse(), ...ahead] });
  }
  const claimant = claims(zones);
  return lines.flatMap((line) => {
    if (line.left && line.right) return [line];
    // The sea on one side, or ground that two zones claim: ask the polygons what is there.
    const [left, right] = besides(line.points).map(claimant);
    return left === right ? [] : [{ ...line, left: left ?? "", right: right ?? "" }];
  });
}

/** A metre to the left and to the right of a line, at the middle of its longest segment. */
function besides(points: Position[]): Position[] {
  let longest = 0;
  let at: Position[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1] as Position;
    const [x2, y2] = points[i] as Position;
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length <= longest) continue;
    longest = length;
    const [dx, dy] = [((x2 - x1) / length) * 1e-5, ((y2 - y1) / length) * 1e-5];
    const [x, y] = [(x1 + x2) / 2, (y1 + y2) / 2];
    at = [
      [x - dy, y + dx],
      [x + dy, y - dx],
    ];
  }
  return at;
}

/** The first zone whose polygons hold a point. */
function claims(zones: Zones): (p: Position) => string | undefined {
  const all = zones.features.map(({ properties, geometry }) => ({
    zone: properties.tzid,
    rings: (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates)
      .flat()
      .map((ring) => {
        let [west, east] = [180, -180];
        for (const [x] of ring) [west, east] = [Math.min(west, x), Math.max(east, x)];
        return { ring, west, east };
      }),
  }));
  return ([lon, lat]) =>
    all.find(({ rings }) => {
      let inside = false;
      for (const { ring, west, east } of rings) {
        if (lon < west || lon > east) continue;
        for (let i = 1; i < ring.length; i++) {
          const [x1, y1] = ring[i - 1] as Position;
          const [x2, y2] = ring[i] as Position;
          if (x1 > lon !== x2 > lon && y1 + ((lon - x1) * (y2 - y1)) / (x2 - x1) > lat)
            inside = !inside;
        }
      }
      return inside;
    })?.zone;
}

/** Douglas-Peucker: the points a line needs to stay within `metres` of the original. */
export function simplify(points: Position[], metres: number): Position[] {
  const degree = 111_320;
  const k = Math.cos(((points[0]?.[1] ?? 0) * Math.PI) / 180) * degree;
  const xy = points.map(([x, y]) => [x * k, y * degree] as const);
  const keep = new Set([0, points.length - 1]);
  const todo: [number, number][] = [[0, points.length - 1]];
  for (let part = todo.pop(); part; part = todo.pop()) {
    const [from, to] = part;
    const [ax, ay] = xy[from] as readonly [number, number];
    const [bx, by] = xy[to] as readonly [number, number];
    const [dx, dy] = [bx - ax, by - ay];
    const length = dx * dx + dy * dy;
    let worst = metres;
    let split = -1;
    for (let i = from + 1; i < to; i++) {
      const [x, y] = xy[i] as readonly [number, number];
      const [px, py] = [x - ax, y - ay];
      const t = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d <= worst) continue;
      worst = d;
      split = i;
    }
    if (split < 0) continue;
    keep.add(split);
    todo.push([from, split], [split, to]);
  }
  return points.filter((_, i) => keep.has(i));
}

/** A line of names, then a line per border: two letters for its zones and the encoded points. */
export function encodeBorders(lines: Line[], rename: (zone: string) => string): string {
  const names = [...new Set(lines.flatMap((l) => [l.left, l.right]))].filter(Boolean).sort();
  const letter = (zone: string) =>
    String.fromCharCode(65 + (zone ? names.indexOf(zone) : names.length));
  // (Asia/Dubai: the clock of Georgia and Armenia, and here also of Azerbaijan and a part of Russia)
  const served = (zone: string) => zone.startsWith("Europe/") || zone === "Asia/Dubai";
  const rows = lines.flatMap(({ left, right, points }) => {
    const fine = left && right && (served(left) || served(right));
    const line = simplify(points, fine ? LAND_M : SEA_M);
    // an islet smaller than the tolerance
    if (line.length < 3 && key(points[0] as Position) === key(points.at(-1) as Position)) return [];
    return [letter(left) + letter(right) + encodePolyline(line, Math.log10(BORDER_STEPS))];
  });
  return [names.map(rename).join(" "), ...rows].join("\n");
}

/**
 * A letter per square degree, from the south-west, row by row: capital where the whole square
 * keeps one clock, small where a border crosses it (then the zone most of it has).
 */
export function encodeGrid(borders: string, lines: Line[]): { zones: string[]; rows: string[] } {
  const zoneAt = zoneLookup(borders);
  const crossed = new Set<string>();
  for (const { left, right, points } of lines) {
    if (!left || !right) continue;
    // neighbours too where the border runs along the edge of a square
    for (const [x, y] of points)
      for (const dx of [-0.01, 0.01])
        for (const dy of [-0.01, 0.01]) crossed.add(`${Math.floor(x + dx)},${Math.floor(y + dy)}`);
  }
  const zones: string[] = [];
  const rows: string[] = [];
  const parts = 6;
  for (let y = BOX.south; y < BOX.north; y++) {
    let row = "";
    for (let x = BOX.west; x < BOX.east; x++) {
      const count = new Map<string, number>();
      for (let i = 0; i <= parts; i++)
        for (let j = 0; j <= parts; j++) {
          const zone = zoneAt([x + i / parts, y + j / parts]);
          count.set(zone, (count.get(zone) ?? 0) + 1);
        }
      const [zone] = [...count].reduce((a, b) => (b[1] > a[1] ? b : a));
      if (!zones.includes(zone)) zones.push(zone);
      const letter = String.fromCharCode(65 + zones.indexOf(zone));
      row += count.size > 1 || crossed.has(`${x},${y}`) ? letter.toLowerCase() : letter;
    }
    rows.push(row);
  }
  return { zones, rows };
}

/** Whether two zones show the same time through the coming years. */
function sameClock(a: string, b: string): boolean {
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short", timeStyle: "short" });
  const [fa, fb] = [format(a), format(b)];
  for (let day = 0; day < 1200; day++) {
    const at = Date.now() + day * 86_400_000;
    if (fa.format(at) !== fb.format(at)) return false;
  }
  return true;
}

const HEADER = `// Generated by scripts/data/time-zones.ts from timezone-boundary-builder. Do not edit.
// © OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright`;

/** The Android app's copy. A constant of a class file holds at most 64 kB, so the borders come in parts. */
export function kotlinData(borders: string, zones: string[], rows: string[]): string {
  const parts = [""];
  for (const row of borders.split("\n")) {
    const last = parts.at(-1) as string;
    if (last && last.length + row.length > 30_000) parts.push(row);
    else parts[parts.length - 1] = last ? `${last}\n${row}` : row;
  }
  const list = (items: string[]) => items.map((item) => `    ${JSON.stringify(item)},\n`).join("");
  return `${HEADER}
package org.openwebmap.app.core.geo

internal val ZONE_BORDERS = listOf(
${list(parts)})
internal const val GRID_WEST = ${BOX.west}
internal const val GRID_SOUTH = ${BOX.south}
internal val GRID_ZONES = listOf(
${list(zones)})
internal val GRID_ROWS = listOf(
${list(rows)})
`;
}
export const KOTLIN_DATA = "apps/android/app/src/main/java/org/openwebmap/app/core/geo/ZoneData.kt";

if (import.meta.main) {
  const file = process.argv[2];
  if (!file || process.argv.length > 3)
    throw new Error("usage: node scripts/data/time-zones.ts timezones-now.geojson.zip");
  const json = execFileSync("unzip", ["-p", file], { encoding: "utf8", maxBuffer: 2 ** 29 });
  const lines = borderLines(JSON.parse(json) as Zones);
  // "now" names a zone after its largest city: ours keeps the name the services know
  const borders = encodeBorders(lines, (zone) =>
    sameClock(zone, REGION_TIME_ZONE) ? REGION_TIME_ZONE : zone,
  );
  const { zones, rows } = encodeGrid(borders, lines);
  const root = join(import.meta.dirname, "../..");
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  write(
    "packages/shared/src/zone-borders.ts",
    `${HEADER}\nexport const ZONE_BORDERS = ${JSON.stringify(borders)};\n`,
  );
  write(
    "packages/shared/src/zone-grid.ts",
    `${HEADER}
/** The south-west corner of the first square; a letter per square degree (zone.ts). */
export const GRID_WEST = ${BOX.west};
export const GRID_SOUTH = ${BOX.south};
export const GRID_ZONES = ${JSON.stringify(zones)};
export const GRID_ROWS = ${JSON.stringify(rows)};
`,
  );
  write(KOTLIN_DATA, kotlinData(borders, zones, rows));
  console.log(`${zones.join(", ")}\n${lines.length} borders, ${borders.length} bytes`);
}
