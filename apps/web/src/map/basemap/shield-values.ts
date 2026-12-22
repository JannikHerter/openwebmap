/**
 * The shields of the basemap's road pieces, worked out at build time
 * (scripts/build-shield-tiles.ts) by evaluating the shield layers' expressions (shields.ts
 * `shieldLayers`) with MapLibre's own evaluator, as a worker would while laying out the tile:
 * the country by each country's filter (`within` the outlines), then each slot's text, colour
 * and offset at the tile's zoom. `shieldTileLayers` draws them from these properties.
 */
import {
  createExpression,
  createPropertyExpression,
  type Formatted,
  latest,
  type StylePropertySpecification,
} from "@maplibre/maplibre-gl-style-spec";
import { COUNTRY_BOXES } from "./country-boxes.ts";
import type { ShieldColor } from "./palette.ts";
import {
  SHIELD_COUNTRIES,
  type ShieldCountry,
  shieldLayerId,
  shieldLayers,
  shieldSlots,
  where,
} from "./shields.ts";

/** A point of a tile's geometry (MapLibre's and vector-tile's `Point`). */
type Point = { x: number; y: number };
type Properties = Record<string, string | number | boolean>;
type Tile = { z: number; x: number; y: number };

/**
 * Per slot n (1–3) `text<n>` and `color<n>`, and `offset<n>` (ems) unless 0; `alone` on the
 * neutral shields outside our countries.
 */
export type ShieldTileProps = Record<string, string | number | boolean>;

/** MapLibre's tile extent: features are scaled to it before expressions see them. */
const EXTENT = 8192;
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

/** Each country's filter and its slots' expressions, parsed once. */
function compile() {
  const layers = shieldLayers("basemap");
  return SHIELD_COUNTRIES.map((country) => ({
    country,
    where: filter(where(country)),
    slots: shieldSlots(country).map((slot) => {
      const layer = layers.find((l) => l.id === shieldLayerId(country, slot));
      if (layer?.type !== "symbol" || !layer.filter) throw new Error("no shield layer");
      const layout = layer.layout as Record<string, unknown>;
      return {
        // the filter without its last part, the country (`where`)
        parts: (layer.filter as unknown[]).slice(1, -1).map(filter),
        text: property(layout["text-field"], "text-field"),
        icon: property(layout["icon-image"], "icon-image"),
        offset: layout["text-offset"] ? property(layout["text-offset"], "text-offset") : undefined,
      };
    }),
  }));
}
type Compiled = ReturnType<typeof compile>;
let compiled: Compiled | undefined;
const countries = () => {
  compiled ??= compile();
  return compiled;
};

/** The shields of a road in `country` at `zoom` (a tile's), undefined for none. */
export function shieldProps(
  country: ShieldCountry,
  properties: Properties,
  zoom: number,
): ShieldTileProps | undefined {
  const { slots } = countries().find((c) => c.country === country) as Compiled[number];
  const feature = { type: 2, properties, geometry: [] };
  const out: ShieldTileProps = {};
  slots.forEach((slot, i) => {
    if (!slot.parts.every((p) => p.evaluate({ zoom }, feature))) return;
    const text = (slot.text.evaluate({ zoom }, feature) as Formatted).sections
      .map((s) => s.text)
      .join("");
    const icon = slot.icon.evaluate({ zoom }, feature) as { name: string } | null;
    // the expressions give both or neither; one alone (an empty network shield_text, say)
    // would be a bare number or an empty shield: none rather than a build that stops
    if (!text || !icon) return;
    out[`text${i + 1}`] = text;
    out[`color${i + 1}`] = icon.name.replace("shield-", "") as ShieldColor;
    const x = (slot.offset?.evaluate({ zoom }, feature) as number[] | undefined)?.[0] ?? 0;
    if (x !== 0) out[`offset${i + 1}`] = x;
  });
  if (Object.keys(out).length === 0) return undefined;
  if (shieldSlots(country).length === 1) out.alone = true;
  return out;
}

/**
 * Room left to the rectangles' edges (degrees, ~10 m) where the country is read from the
 * road's bounding box: closer to an edge, the country's filter decides.
 */
const MARGIN = 1e-4;

/** The bounding box of tile geometry in degrees: [west, south, east, north]. */
function lonLatBox(geometry: Point[][], extent: number, tile: Tile) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of geometry)
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  const n = 2 ** tile.z;
  const lon = (px: number) => ((tile.x + px / extent) / n) * 360 - 180;
  const lat = (py: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + py / extent)) / n))) * 180) / Math.PI;
  return [lon(minX), lat(maxY), lon(maxX), lat(minY)] as const;
}

/**
 * The country whose shield layers draw a road piece of a tile (`where`), "other" outside
 * them; undefined if none would: a piece of several lines, some on each side of a border, is
 * within neither country, nor outside them all.
 */
export function shieldCountry(
  type: number,
  geometry: Point[][],
  extent: number,
  tile: Tile,
): ShieldCountry | undefined {
  // well inside one of a country's rectangles: that country. Its filter says yes there, and
  // the outlines don't overlap; MapLibre's `within` is exact but slow (every edge of the
  // outline for every road), and most roads are far from a border.
  const [w, s, e, n] = lonLatBox(geometry, extent, tile);
  for (const c of SHIELD_COUNTRIES)
    if (
      c !== "other" &&
      COUNTRY_BOXES[c].inner.some(
        ([bw, bs, be, bn]) =>
          w > bw + MARGIN && e < be - MARGIN && s > bs + MARGIN && n < bn - MARGIN,
      )
    )
      return c;
  // otherwise each country's filter, on the geometry as MapLibre loads it (scaled to its
  // extent, rounded)
  const scale = EXTENT / extent;
  const feature = {
    type,
    properties: {},
    geometry: geometry.map((ring) =>
      ring.map((p) => ({ x: Math.round(p.x * scale), y: Math.round(p.y * scale) })),
    ),
  };
  return countries().find((c) => c.where.evaluate({ zoom: tile.z }, feature, {}, tile))?.country;
}

export interface ShieldEvaluator {
  /** The shields of a road piece of a basemap tile, undefined for none. */
  (
    properties: Properties,
    type: number,
    geometry: Point[][],
    extent: number,
    tile: Tile,
  ): ShieldTileProps | undefined;
  /**
   * Road pieces in no country's shield layers (no shield, as in the style: a piece of several
   * lines, some on each side of a border), and how often the memo answered.
   */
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
  const evaluate = ((properties, type, geometry, extent, tile) => {
    const kind = properties.kind;
    if (kind !== "highway" && kind !== "major_road" && kind !== "minor_road") return undefined;
    if (properties.ref === undefined && properties.shield_text === undefined) return undefined;
    const country = shieldCountry(type, geometry, extent, tile);
    if (!country) {
      stats.noCountry++;
      return undefined;
    }
    // tiles come zoom by zoom (a PMTiles archive's order): only this zoom's roads are kept,
    // so the memo stays as small as one zoom's distinct roads, per worker thread
    if (tile.z !== memoZoom) {
      memo.clear();
      memoZoom = tile.z;
    }
    const key = JSON.stringify([country, ...READ.map((k) => properties[k] ?? null)]);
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
