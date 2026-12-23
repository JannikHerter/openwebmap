/**
 * The shields of the basemap's road pieces, worked out at build time
 * (scripts/build-shield-tiles.ts): the country by the middle of the piece, then each slot's text,
 * look and offset by evaluating that country's expressions (shields.ts `shieldLayers`,
 * shield-table.ts) with MapLibre's own evaluator, as a worker would while laying out the tile.
 * `shieldTileLayers` draws them from these properties.
 */
import {
  createExpression,
  createPropertyExpression,
  type Formatted,
  latest,
  type StylePropertySpecification,
} from "@maplibre/maplibre-gl-style-spec";
import { countryAt } from "@openwebmap/shared/countries";
import { SHIELD_LOOKS, type ShieldLook } from "./palette.ts";
import { shieldRow } from "./shield-table.ts";
import { NEUTRAL, type ShieldRow, shieldLayers } from "./shields.ts";

/** A point of a tile's geometry (MapLibre's and vector-tile's `Point`). */
type Point = { x: number; y: number };
type Properties = Record<string, string | number | boolean>;
type Tile = { z: number; x: number; y: number };

/**
 * Per slot n (1–3) `text<n>` and `color<n>`, and `offset<n>` (ems) unless 0; `alone` on the
 * neutral shields outside the countries of the table. `color<n>` is one of the six looks every
 * app knows; `look<n>` is there too where the shield has a later one (palette.ts `like`).
 */
export type ShieldTileProps = Record<string, string | number | boolean>;

/** The properties the shield expressions read; the others don't change a shield. */
const READ = [
  "kind",
  "kind_detail",
  "ref",
  "shield_text",
  ...[1, 2, 3, 4].flatMap((i) => [`network_${i}`, `shield_text_${i}`]),
];

interface Evaluated {
  evaluate(globals: object, feature?: object, state?: object, canonical?: object): unknown;
}

function property(value: unknown, name: string): Evaluated {
  const specs = latest.layout_symbol as unknown as Record<string, StylePropertySpecification>;
  const parsed = createPropertyExpression(value, name, specs[name] as never);
  if (parsed.result !== "success")
    throw new Error(`${name}: ${parsed.value.map((e) => e.message).join()}`);
  return parsed.value as unknown as Evaluated;
}

function filter(value: unknown): Evaluated {
  const parsed = createExpression(value, latest.filter as never);
  if (parsed.result !== "success")
    throw new Error(`filter: ${parsed.value.map((e) => e.message).join()}`);
  return parsed.value as unknown as Evaluated;
}

/** A row's slots, parsed once. Countries can share a row. */
const compile = (row: ShieldRow) =>
  shieldLayers("basemap", row)
    .toReversed()
    .map((layer) => {
      const layout = layer.layout as Record<string, unknown>;
      return {
        filter: filter(layer.filter),
        text: property(layout["text-field"], "text-field"),
        icon: property(layout["icon-image"], "icon-image"),
        offset: layout["text-offset"] ? property(layout["text-offset"], "text-offset") : undefined,
      };
    });
const compiled = new Map<ShieldRow, ReturnType<typeof compile>>();

/** The shields of a road in `country` ("de") at `zoom` (a tile's), undefined for none. */
export function shieldProps(
  country: string | undefined,
  properties: Properties,
  zoom: number,
): ShieldTileProps | undefined {
  const row = shieldRow(country);
  let slots = compiled.get(row);
  if (!slots) {
    slots = compile(row);
    compiled.set(row, slots);
  }
  const feature = { type: 2, properties, geometry: [] };
  const out: ShieldTileProps = {};
  slots.forEach((slot, i) => {
    if (!slot.filter.evaluate({ zoom }, feature)) return;
    const text = (slot.text.evaluate({ zoom }, feature) as Formatted).sections
      .map((s) => s.text)
      .join("");
    const icon = slot.icon.evaluate({ zoom }, feature) as { name: string } | null;
    // the expressions give both or neither; one alone (an empty network shield_text, say)
    // would be a bare number or an empty shield: none rather than a build that stops
    if (!text || !icon) return;
    const name = icon.name.replace("shield-", "") as ShieldLook;
    const look = SHIELD_LOOKS[name];
    out[`text${i + 1}`] = text;
    out[`color${i + 1}`] = "like" in look ? look.like : name;
    if ("like" in look) out[`look${i + 1}`] = name;
    const x = (slot.offset?.evaluate({ zoom }, feature) as number[] | undefined)?.[0] ?? 0;
    if (x !== 0) out[`offset${i + 1}`] = x;
  });
  if (Object.keys(out).length === 0) return undefined;
  if (row === NEUTRAL) out.alone = true;
  return out;
}

/** Halfway along a line. */
function middle(line: Point[]): Point {
  const lengths = line.slice(1).map((p, i) => {
    const q = line[i] as Point;
    return Math.hypot(p.x - q.x, p.y - q.y);
  });
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length > 0) {
      const a = line[i] as Point;
      const b = line[i + 1] as Point;
      return { x: a.x + ((b.x - a.x) * left) / length, y: a.y + ((b.y - a.y) * left) / length };
    }
    left -= length;
  }
  return line[0] as Point;
}

/**
 * The country whose signs a road piece of a tile gets: where its middle is, as that is where
 * MapLibre draws the shield (`line-center`). A piece of several lines has a shield on each: the
 * line with the most points decides. Undefined outside the countries we know.
 */
export function shieldCountry(geometry: Point[][], extent: number, tile: Tile): string | undefined {
  const line = geometry.reduce((a, b) => (b.length > a.length ? b : a), []);
  if (line.length === 0) return undefined;
  const { x, y } = middle(line);
  const n = 2 ** tile.z;
  return countryAt([
    ((tile.x + x / extent) / n) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + y / extent)) / n))) * 180) / Math.PI,
  ]);
}

export interface ShieldEvaluator {
  /** The shields of a road piece of a basemap tile, undefined for none. */
  (
    properties: Properties,
    geometry: Point[][],
    extent: number,
    tile: Tile,
  ): ShieldTileProps | undefined;
  /** Road pieces outside every country, and how often the memo answered. */
  stats: { noCountry: number; evaluated: number; memoized: number };
}

/**
 * `shieldProps` for the road pieces of tiles, remembered per country, zoom and the properties
 * the expressions read: most roads repeat (an Autobahn is hundreds of pieces).
 */
export function shieldEvaluator(): ShieldEvaluator {
  const memo = new Map<string, ShieldTileProps | null>();
  let memoZoom = -1;
  const stats = { noCountry: 0, evaluated: 0, memoized: 0 };
  const evaluate = ((properties, geometry, extent, tile) => {
    const kind = properties.kind;
    if (kind !== "highway" && kind !== "major_road" && kind !== "minor_road") return undefined;
    if (properties.ref === undefined && properties.shield_text === undefined) return undefined;
    const country = shieldCountry(geometry, extent, tile);
    if (!country) stats.noCountry++;
    // tiles come zoom by zoom (a PMTiles archive's order): only this zoom's roads are kept,
    // so the memo stays as small as one zoom's distinct roads, per worker thread
    if (tile.z !== memoZoom) {
      memo.clear();
      memoZoom = tile.z;
    }
    const key = JSON.stringify([country ?? null, ...READ.map((k) => properties[k] ?? null)]);
    let out = memo.get(key);
    if (out === undefined) {
      stats.evaluated++;
      out = shieldProps(country, properties, tile.z) ?? null;
      // Large regions have many distinct road numbers even in one zoom. The
      // next occurrence after eviction runs the same expressions again.
      if (memo.size >= 32_768) memo.clear();
      memo.set(key, out);
    } else stats.memoized++;
    return out ?? undefined;
  }) as ShieldEvaluator;
  evaluate.stats = stats;
  return evaluate;
}
