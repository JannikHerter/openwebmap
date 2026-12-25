/**
 * What the readers of the basemap's tiles need of them, worked out from the readers themselves:
 * apps/tiles/keep.json, which `owm-tiles slim` (scripts/data/convert-tiles.sh) follows when it
 * leaves the rest out of data/tiles/basemap.pmtiles (docs/map-style.md#slim-tiles).
 *
 *   pnpm --filter @openwebmap/web basemap-keep           # write
 *   pnpm --filter @openwebmap/web basemap-keep --check   # fail if the file is stale
 *
 * A rule is a filter on one of the tiles' layers, the zooms it counts at and the attributes
 * read of the features it takes. The tool keeps a feature that any rule takes, with those
 * attributes and the ones the filters need to answer as before. The rules are
 * - every layer of every style the web app and the Android app can build,
 * - the same of every Android version released: installed apps read the same archive. Rules of
 *   `android-<version>` are only ever added to, so each version's stay when the style moves on,
 * - the code that reads tiles or their features itself (READERS, and `CLICKED`).
 *
 * After a change here the tiles on the servers don't have what the new rules ask for until
 * they are built again (monthly, or `download.sh tiles`): ship the style after that, or let it
 * do without.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { convertFilter, isExpression } from "@maplibre/maplibre-gl-style-spec";
import type { LayerSpecification } from "maplibre-gl";
import { MAP_MAXZOOM } from "../../places/src/offline-corridor.ts";
import { PREVIEW_READS } from "../../places/src/preview/map-image.ts";
import { SEA_ZOOM } from "../../places/src/tides/sea.ts";
import { LANGUAGES } from "../src/lib/i18n.ts";
import { SHIELD_TABLE } from "../src/map/basemap/shield-table.ts";
import { NEUTRAL, shieldLayers } from "../src/map/basemap/shields.ts";
import { BASEMAP_SOURCE, buildStyle } from "../src/map/style.ts";
import { LANDMARK_FILTER } from "../src/nav/wording.ts";
import { BASEMAP_MAX_ZOOM } from "../src/offline/offline.ts";
import { LANG, nativeAssets, ORIGIN } from "./export-native-style.ts";
import { fillShieldTemplate } from "./native-shields.ts";

export const KEEP_FILE = new URL("../../tiles/keep.json", import.meta.url);

export interface Rule {
  layer: string;
  /** Zooms (a map's, for the deepest tiles also further in than theirs): from, up to and not including. */
  zooms: [number, number];
  /** A MapLibre expression; `["maybe"]` stands for what only a renderer can say (`within`). */
  filter: unknown;
  reads: string[];
  by: string[];
}

export interface Ids {
  layer: string;
  zooms: [number, number];
  filter: unknown;
  /** Only of the features that touch one this filter takes. Without it, of all. */
  near?: unknown;
}

export interface Keep {
  /**
   * The zooms of tiles that are drawn further in too: the archive's last one, and the last one
   * of the copies the Android app downloads.
   */
  deepest: number[];
  /** The features whose ids are used. */
  ids: Ids[];
  rules: Rule[];
}

const LANGS = LANGUAGES.map((l) => l.id);
const NAMES = ["name", ...LANGS.map((l) => `name:${l}`)];
/** Further in than any map goes. */
const MAX_ZOOM = 24;

/**
 * `setFeatureState`: buildings3d.ts and BuildingParts3d.kt mark the outlines that have building
 * parts in them, in every tile they are cut into; labelOcclusion.ts marks POIs (and tells
 * buildings without an id by their shape). Ids are a tenth of a town's tile. Installed Android
 * apps read them too: only ever add here, in CLICKED and in READERS.
 */
const IDS: Ids[] = [
  {
    layer: "buildings",
    zooms: [14, MAX_ZOOM],
    filter: ["==", ["geometry-type"], "Polygon"],
    near: ["==", ["get", "kind"], "building_part"],
  },
  { layer: "pois", zooms: [0, MAX_ZOOM], filter: true },
];

/**
 * What the apps read of features the map draws (queryRenderedFeatures, querySourceFeatures),
 * beyond what draws them: by the style layers' tile layer. Clicks and the keyboard
 * (MapInteractions.tsx, MapKeyboard.tsx, MapController.kt `hitTest`), the parts added to the
 * POI layer's filter (QuietPois.tsx, indoor.ts), 3D buildings (buildings3d.ts,
 * labelOcclusion.ts, house.ts, BuildingParts3d.kt).
 */
const CLICKED: Record<string, string[]> = {
  pois: ["kind", "overture", ...NAMES],
  places: ["kind", ...NAMES],
  buildings: ["kind", "height", "min_height"],
  roads: ["name"],
};

const NAMED_POINT = ["all", ["==", ["geometry-type"], "Point"], ["has", "name"]];

/** The code that reads tiles without a style. */
const READERS: Rule[] = [
  // offline/search.ts, core/offline/search/MapLabels.kt
  ...["places", "pois"].map((layer) => ({
    layer,
    zooms: [0, MAP_MAXZOOM + 1] as [number, number],
    filter: NAMED_POINT,
    reads: ["name", "kind"],
    by: ["label search"],
  })),
  // Navigation.tsx `useLandmark`, MapController.kt `poisNear`
  {
    layer: "pois",
    zooms: [0, MAX_ZOOM],
    filter: ["all", ["has", "name"], expression(LANDMARK_FILTER)],
    reads: ["kind", "overture", ...NAMES],
    by: ["landmarks"],
  },
  // apps/places/src/preview/map-image.ts
  ...PREVIEW_READS.map((r) => ({ ...r, by: ["link preview"] })),
  // apps/places/src/tides/sea.ts: which water is nearest, and whether it is the sea
  {
    layer: "water",
    zooms: [SEA_ZOOM, SEA_ZOOM + 1],
    filter: ["==", ["geometry-type"], "Polygon"],
    reads: ["kind"],
    by: ["tides"],
  },
];

/** Legacy filters (`["in", "kind", …]`) as expressions. */
function expression(filter: unknown): unknown {
  if (filter === undefined) return true;
  if (typeof filter === "boolean") return filter;
  const f = filter as Parameters<typeof convertFilter>[0];
  return isExpression(f) && !legacy(f) ? f : convertFilter(f);
}
/** `["==", "kind", …]`, `["in", "kind", …]`: an attribute's bare name, which no expression has there. */
function legacy(f: unknown): boolean {
  if (!Array.isArray(f)) return false;
  if (["all", "any", "none"].includes(f[0])) return f.slice(1).some(legacy);
  return ["==", "!=", "<", "<=", ">", ">=", "in", "!in", "!has"].includes(f[0])
    ? typeof f[1] === "string"
    : false;
}

/**
 * `within` needs the outlines of countries, and the tool doesn't count a road's numbers (`split`,
 * for its second and third shield): left out, it keeps what they might take.
 */
function decidable(e: unknown): unknown {
  if (!Array.isArray(e)) return e;
  if (e[0] === "literal") return e;
  if (e[0] === "within" || e[0] === "split") return ["maybe"];
  const out = e.map(decidable);
  const args = out.slice(1);
  const open = args.filter((v) => Array.isArray(v) && v[0] === "maybe").length;
  // a number worked out from an unknown one is as unknown, and so is a test of unknowns only
  const unknown = ["length", "+", "<"].includes(e[0])
    ? open > 0
    : ["all", "any", "!"].includes(e[0]) && open > 0 && open === args.length;
  return unknown ? ["maybe"] : out;
}

/** The attributes an expression or a whole layer reads. */
function readsOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    if (value[0] === "literal") return out;
    if (value[0] === "get" || value[0] === "has") {
      if (value.length !== 2 || typeof value[1] !== "string")
        throw new Error(`which attribute is read? ${JSON.stringify(value)}`);
      out.add(value[1]);
    }
    if (value[0] === "properties") throw new Error("a layer that reads every attribute");
    for (const v of value) readsOf(v, out);
  } else if (value && typeof value === "object") {
    // legacy functions and "{name}" in texts aren't used, and would be missed here
    if ("property" in value) throw new Error(`a legacy function: ${JSON.stringify(value)}`);
    for (const v of Object.values(value)) readsOf(v, out);
  } else if (typeof value === "string" && /\{[^}]+\}/.test(value))
    throw new Error(`a text with a token: ${value}`);
  return out;
}

/** The rules of a style's layers that draw the basemap. */
export function rulesOf(layers: LayerSpecification[], by: string, langs = LANGS): Rule[] {
  const out: Rule[] = [];
  for (const layer of layers) {
    if (!("source" in layer) || layer.source !== BASEMAP_SOURCE) continue;
    const { "source-layer": tiles, minzoom = 0, maxzoom = MAX_ZOOM } = layer;
    const { filter, metadata } = layer as { filter?: unknown; metadata?: Record<string, unknown> };
    if (!tiles) throw new Error(`${layer.id} has no source-layer`);
    const reads = [...readsOf([layer.layout, layer.paint]), ...(CLICKED[tiles] ?? [])];
    // the Android app's exported styles name the language when they are loaded
    const read = reads.flatMap((r) => (r === `name:${LANG}` ? langs.map((l) => `name:${l}`) : [r]));
    for (const f of [filter, metadata?.["owm:transit-filter"]]) {
      if (f === undefined && f !== filter) continue;
      if (minzoom >= maxzoom) continue;
      out.push({
        layer: tiles,
        zooms: [Math.floor(minzoom), Math.ceil(maxzoom)],
        filter: decidable(expression(f)),
        reads: read,
        by: [by],
      });
    }
  }
  return out;
}

function webRules(): Rule[] {
  const out: Rule[] = [];
  const both = [false, true];
  // (the languages differ in their names only)
  for (const dark of both)
    for (const base of ["map", "satellite"] as const)
      for (const lite of both)
        for (const globe of both)
          for (const driving3d of both)
            for (const overlays of both)
              for (const lang of !globe && !lite ? LANGS : ["en"])
                out.push(
                  ...rulesOf(
                    buildStyle({
                      dark,
                      base,
                      lite,
                      globe,
                      driving3d,
                      terrain: overlays,
                      terrain3d: overlays,
                      transit: overlays,
                      hiking: overlays,
                      cycling: overlays,
                      indoor: overlays,
                      lang,
                      origin: ORIGIN,
                    }).layers,
                    "web",
                  ),
                );
  return out;
}

/** The shields' own tiles are built from the basemap by these expressions (build-shield-tiles.ts). */
const shieldRules = (): Rule[] =>
  [NEUTRAL, ...Object.values(SHIELD_TABLE)].flatMap((row) =>
    rulesOf(shieldLayers(BASEMAP_SOURCE, row), "shield tiles"),
  );

/** A style's layers, from any of the Android app's style files. */
export const layersOf = (json: string): LayerSpecification[] => {
  const style = JSON.parse(json);
  // local-shields.json: the app fills in a few countries, here all of them
  if ("countries" in style) return fillShieldTemplate(style, Object.keys(style.countries));
  return Array.isArray(style) ? style : style.layers;
};

/** The rules of an Android version, from its app's assets/style files. */
export const androidRules = (files: string[], version: string): Rule[] =>
  files.flatMap((json) => rulesOf(layersOf(json), `android-${version}`));

/** The version the app is built as now. */
export function androidVersion(): string {
  const gradle = readFileSync(
    new URL("../../android/app/build.gradle.kts", import.meta.url),
    "utf8",
  );
  const version = /versionName = "([\d.]+)"/.exec(gradle)?.[1];
  if (!version) throw new Error("no versionName in build.gradle.kts");
  return version;
}

/** The same filter over the same zooms once, with everything read of what it takes. */
function merged(rules: Rule[]): Rule[] {
  const by = new Map<string, Rule>();
  for (const r of rules) {
    const key = JSON.stringify([r.layer, r.zooms, r.filter]);
    const have = by.get(key);
    if (have) {
      have.reads = [...new Set([...have.reads, ...r.reads])];
      have.by = [...new Set([...have.by, ...r.by])];
    } else by.set(key, { ...r, reads: [...new Set(r.reads)] });
  }
  const order = new Intl.Collator("en", { numeric: true }).compare;
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, r]) => ({ ...r, reads: r.reads.sort(), by: r.by.sort(order) }));
}

/** The rules of released apps in `before` stay; everything else is worked out again. */
export function keepOf(before: Rule[], more: Rule[] = []): Keep {
  const released = before.flatMap((r) => {
    const by = r.by.filter((b) => /^android-\d/.test(b));
    // its reads include what others read of it: at worst a few attributes too many
    return by.length ? [{ ...r, by }] : [];
  });
  const android = androidRules(Object.values(nativeAssets()), androidVersion());
  return {
    deepest: [MAP_MAXZOOM, BASEMAP_MAX_ZOOM],
    ids: IDS,
    rules: merged([...released, ...more, ...android, ...webRules(), ...shieldRules(), ...READERS]),
  };
}

export function readKeep(): Keep {
  return JSON.parse(readFileSync(KEEP_FILE, "utf8"));
}

/** One rule per line, so that a change can be read. */
export function keepText(keep: Keep): string {
  const { rules, ...rest } = keep;
  const head = JSON.stringify(rest).slice(0, -1);
  return `${head},"rules":[\n${rules.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`;
}

if (import.meta.main) {
  const text = keepText(keepOf(readKeep().rules));
  const same = text === readFileSync(KEEP_FILE, "utf8");
  if (process.argv.includes("--check")) {
    if (!same) {
      console.error("apps/tiles/keep.json is stale: pnpm --filter @openwebmap/web basemap-keep");
      process.exit(1);
    }
  } else if (!same) {
    writeFileSync(KEEP_FILE, text);
    console.log("wrote apps/tiles/keep.json: the served tiles need a rebuild before they have it");
  }
}
