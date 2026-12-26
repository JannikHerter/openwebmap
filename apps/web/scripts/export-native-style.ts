/**
 * Writes the map styles of the Android app (apps/android/app/src/main/assets/style/) from the
 * web app's own style builder, so both draw the same map:
 *
 *   pnpm --filter @openwebmap/web export-native-style          # write
 *   pnpm --filter @openwebmap/web export-native-style --check  # fail if the files are stale
 *
 * Run it after changing map/style.ts or map/basemap/. The app replaces
 * `https://owm.invalid` with its server, `name:xx` with the label language and `"owm:region"` and
 * `"owm:camera"` with the server's region at runtime (core/geo/ServedRegion.kt).
 *
 * Leave out the web app's feature-state rule for the labels behind 3D buildings (the app
 * doesn't look for them) and the HTML of the attributions (the app shows credits in its own
 * "About").
 *
 * The layers the user switches on and off (relief, hiking and cycle routes, indoor maps, public
 * transport, ski pistes and lifts, cycle tracks and lanes, how hard paths are and huts) are in
 * every file, each tagged with its group in `metadata["owm:layer"]`: the app drops the groups that
 * are off before it loads the style (StyleLayers.kt), so they sit where the web app puts them without one file per combination. The one basemap layer public
 * transport changes, the POIs, carries its filter for that in `metadata["owm:transit-filter"]`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { desktopCameraBounds } from "../src/config.ts";
import { CYCLEWAY_LEGEND, CYCLEWAYS, cyclewayLayers } from "../src/cycling/style.ts";
import { TRAIL_LEGEND, TRAILS, trailLayers } from "../src/hiking/style.ts";
import { labelText } from "../src/map/basemap/layers.ts";
import { POI_LAYER, POI_LAYERS } from "../src/map/basemap/pois.ts";
import { LEGEND_LAYERS } from "../src/map/legend.ts";
import {
  BASEMAP_SOURCE,
  buildStyle,
  HILLSHADE_LAYER,
  LABELS_START_LAYER,
  regionPolygon,
  type StyleOptions,
} from "../src/map/style.ts";
import { isPlace } from "../src/map/themeTap.ts";
import { LIFT_LEGEND, liftLayers, PISTE_LEGEND, PISTES, pisteLayers } from "../src/ski/style.ts";
import { shieldTemplate } from "./native-shields.ts";

/** Replaced by the app with the server it talks to. */
export const ORIGIN = "https://owm.invalid";
/** Stands for the label language in the files; the app puts en, de, nl or fr there. */
export const LANG = "xx";

const outDir = new URL("../../android/app/src/main/assets/style/", import.meta.url);

/** The layer groups the app switches itself (the web app's map layers of the same names). */
export const OPTIONAL_LAYERS = [
  "terrain",
  "hiking",
  "cycling",
  "indoor",
  "transit",
  "pistes",
  // (with the hiking routes and with the pistes)
  "lifts",
  // (with the cycle routes)
  "cycleways",
  // (with the hiking routes)
  "trails",
] as const;
export type OptionalLayer = (typeof OPTIONAL_LAYERS)[number];

function groupOf(id: string): OptionalLayer {
  if (id === HILLSHADE_LAYER) return "terrain";
  if (id.startsWith("owm-indoor-")) return "indoor";
  if (/^owm-(routes|junctions)-hiking\b/.test(id)) return "hiking";
  if (/^owm-(routes|junctions)-cycling\b/.test(id)) return "cycling";
  if (id.startsWith("owm-pt-")) return "transit";
  if (id.startsWith("owm-cycleways-")) return "cycleways";
  if (id.startsWith("owm-trails-")) return "trails";
  if (id.startsWith("owm-pistes-")) return "pistes";
  if (/^owm-lifts\b/.test(id)) return "lifts";
  throw new Error(
    `layer ${id} comes with a map layer, but which one? (export-native-style.ts groupOf)`,
  );
}

/** The style with the themes' layers where the web app adds them (src/map/theme.ts). */
function withThemes(style: StyleSpecification, dark: boolean, lang: string): StyleSpecification {
  const at = style.layers.findIndex(
    ({ id }) => id === LABELS_START_LAYER || id.startsWith("owm-route"),
  );
  const poi = style.layers.findIndex(({ id }) => id === POI_LAYER) + 1;
  const trails = trailLayers(dark, labelText(lang) as never);
  const themes = [PISTES, CYCLEWAYS, TRAILS].map(({ source, tiles }) => [
    source,
    { type: "vector", url: `pmtiles://${ORIGIN}${tiles}` },
  ]);
  return {
    ...style,
    sources: { ...style.sources, ...Object.fromEntries(themes) },
    layers: [
      ...style.layers.slice(0, at),
      ...pisteLayers(dark),
      ...liftLayers(dark),
      // (MapLibre Native doesn't find what it draws invisibly: the app asks for the lines)
      ...cyclewayLayers(dark).filter(({ id }) => !id.endsWith("hit")),
      ...trails.filter((l) => !isPlace(l) && !l.id.endsWith("hit")),
      ...style.layers.slice(at, poi),
      ...trails.filter(isPlace),
      ...style.layers.slice(poi),
    ],
  };
}

/** The style with all optional layers, each tagged with its group. */
function withOptionalLayers(options: StyleOptions): StyleSpecification {
  const plain = new Map(buildStyle(options).layers.map((l) => [l.id, l]));
  const all = withThemes(
    buildStyle({
      ...options,
      terrain: true,
      hiking: true,
      cycling: true,
      indoor: true,
      transit: true,
    }),
    options.dark || options.base === "satellite",
    options.lang ?? LANG,
  );
  return {
    ...all,
    layers: all.layers.map((layer) => {
      const before = plain.get(layer.id);
      if (!before) return { ...layer, metadata: { "owm:layer": groupOf(layer.id) } };
      if (JSON.stringify(before) === JSON.stringify(layer)) return layer;
      // public transport shows only the transit POIs below zoom 17 (transitPois): the plain
      // POI layers, with that filter for the app to swap in
      const { filter, ...rest } = layer as LayerSpecification & { filter?: unknown };
      const { filter: _plainFilter, ...plainRest } = before as LayerSpecification & {
        filter?: unknown;
      };
      if (!POI_LAYERS.includes(layer.id) || JSON.stringify(rest) !== JSON.stringify(plainRest))
        throw new Error(`a map layer changes the basemap's layer ${layer.id}: not in the app`);
      return { ...before, metadata: { "owm:transit-filter": filter } } as LayerSpecification;
    }),
  };
}

function forNative(style: StyleSpecification): StyleSpecification {
  const sources = Object.fromEntries(
    Object.entries(style.sources).map(([id, source]) => {
      const { attribution: _attribution, ...rest } = source as { attribution?: string };
      return [id, rest];
    }),
  ) as StyleSpecification["sources"];
  const layers = style.layers.map((layer) =>
    // The app marks the outlines with building parts itself (BuildingParts3d.kt).
    layer.type === "fill-extrusion" ? layer : withoutFeatureState(layer),
  );
  // The app ships every glyph range of these fonts for offline use. The same files also
  // let the map place its labels without a network round trip when online.
  return {
    ...style,
    glyphs: "asset://offline/fonts/{fontstack}/{range}.pbf",
    sources,
    layers: listsAsMatch(layers),
  };
}

/**
 * `["in", x, ["literal", ["a", "b"]]]` as `["match", x, ["a", "b"], true, false]`, the same
 * answer for every value. MapLibre Native copies the whole list twice each time an `in` is
 * evaluated: for the ground's 17 layers and every area of every tile, a quarter of the tile
 * workers' time around Köln. A match looks the value up in a hash table. The web map keeps its
 * `in` (MapLibre GL JS doesn't copy).
 */
export function listsAsMatch<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (!Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, listsAsMatch(v)])) as T;
  if (value[0] === "literal") return value;
  const list = value[0] === "in" && value[2]?.[0] === "literal" ? value[2][1] : undefined;
  // not a text searched in a text, and match wants every value once
  if (Array.isArray(list) && list.length > 0 && list.every((v) => typeof v === "string"))
    return ["match", value[1], [...new Set(list)], true, false] as T;
  return value.map(listsAsMatch) as T;
}

/** Paint values that only feature-state changes (the POIs hidden behind 3D buildings): left out. */
function withoutFeatureState(layer: LayerSpecification): LayerSpecification {
  if (!("paint" in layer) || !layer.paint) return layer;
  const paint = Object.entries(layer.paint).filter(
    ([, value]) => !JSON.stringify(value).includes('"feature-state"'),
  );
  if (paint.length === Object.keys(layer.paint).length) return layer;
  return { ...layer, paint: Object.fromEntries(paint) } as LayerSpecification;
}

const base: StyleOptions = {
  dark: false,
  base: "map",
  terrain: false,
  terrain3d: false,
  origin: ORIGIN,
  lang: LANG,
};

export const STYLES: Record<string, StyleOptions> = {
  light: base,
  dark: { ...base, dark: true },
  satellite: { ...base, base: "satellite" },
  // below zoom 5, where the imagery begins, the dark map
  "satellite-dark": { ...base, base: "satellite", dark: true },
};

/** As the file has it: without the region this build was made for. */
function withoutRegion(value: unknown): string {
  const camera = JSON.stringify(desktopCameraBounds().flat());
  return `${JSON.stringify(value)
    .replaceAll(JSON.stringify(regionPolygon()), '"owm:region"')
    .replaceAll(`"bounds":${camera}`, '"bounds":"owm:camera"')}\n`;
}

export function nativeStyle(options: StyleOptions): string {
  return withoutRegion(forNative(withOptionalLayers(options)));
}

/**
 * The downloads and older servers have no shield tiles. All four looks can use the same
 * expressions to read shields from the basemap's roads: a template the app fills in for the
 * countries it needs (native-shields.ts). Kept out of the styles the phone normally parses
 * (more than half a megabyte, docs/map-style.md#road-shields).
 */
export function nativeAssets(): Record<string, string> {
  const assets = Object.fromEntries(
    Object.entries(STYLES).map(([name, options]) => [name, nativeStyle(options)]),
  );
  const template = shieldTemplate(BASEMAP_SOURCE, listsAsMatch);
  return { ...assets, "local-shields": `${JSON.stringify(template)}\n` };
}

/** The map layers' legends (map/legend.ts) in each look, for the app's (core/model/Legends.kt). */
export function legendAsset(): string {
  const layers = {
    ...LEGEND_LAYERS,
    pistes: PISTE_LEGEND,
    lifts: LIFT_LEGEND,
    cycleways: CYCLEWAY_LEGEND,
    trails: TRAIL_LEGEND,
  };
  const legends = Object.entries(layers).map(([id, { key, ...layer }]) => [
    id,
    { ...layer, key: { light: key("light"), dark: key("dark"), satellite: key("satellite") } },
  ]);
  return `${JSON.stringify(Object.fromEntries(legends))}\n`;
}

/**
 * The app gets each language by replacing the placeholder in the label expressions (the
 * English fallbacks in them stay). That only holds while the label expressions name the
 * language in one place (basemap/layers.ts `labelText`): checked on every export.
 */
function checkLanguageSwap(): void {
  for (const lang of ["en", "de", "nl", "fr"]) {
    const swapped = nativeStyle(base).replaceAll(`name:${LANG}`, `name:${lang}`);
    if (swapped !== nativeStyle({ ...base, lang }))
      throw new Error(
        `labels in "${lang}" are more than a "name:${LANG}" swap: export a style per language`,
      );
  }
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  checkLanguageSwap();
  if (!check) mkdirSync(outDir, { recursive: true });
  let stale = false;
  for (const [name, json] of Object.entries({ ...nativeAssets(), legend: legendAsset() })) {
    const file = new URL(`${name}.json`, outDir);
    if (check) {
      let current = "";
      try {
        current = readFileSync(file, "utf8");
      } catch {
        // missing counts as stale
      }
      if (current !== json) {
        stale = true;
        console.error(`stale: ${file.pathname}`);
      }
    } else {
      writeFileSync(file, json);
      console.log(`wrote ${file.pathname} (${Math.round(json.length / 1024)} kB)`);
    }
  }
  if (stale) {
    console.error("run: pnpm --filter @openwebmap/web export-native-style");
    process.exit(1);
  }
}
