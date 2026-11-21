import { layers, namedFlavor } from "@protomaps/basemaps";
import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { REGION_BOUNDS } from "../config.ts";
import { language } from "../lib/i18n.ts";

/** Layer that our overlays (traffic, routes) are inserted below, so labels stay readable. */
export const LABELS_START_LAYER = "roads_labels_minor";

export const BASEMAP_SOURCE = "protomaps";
/** Aerial imagery through the places service (ADR 0005). */
export const IMAGERY_SOURCE = "owm-imagery";
export const IMAGERY_LAYER = "owm-imagery";
/** Terrain (Mapterhorn, terrarium-encoded): hillshade + 3D terrain. */
export const DEM_SOURCE = "owm-dem";
/** Same tiles for the 3D terrain (MapLibre renders better with separate sources). */
export const TERRAIN_SOURCE = "owm-terrain";
export const HILLSHADE_LAYER = "owm-hillshade";
export const CONTOUR_SOURCE = "owm-contours";

/** 3D buildings; shown only while the map is tilted (see MapView). */
export const BUILDINGS_3D_LAYER = "owm-buildings-3d";

/** Layers of the base style are drawn over these: imagery and hillshade go right above. */
const LAST_GROUND_LAYER = "landuse_pier";

/** Sources that belong to the style itself (rebuilt by buildStyle, not carried over). */
const STYLE_SOURCES = new Set([
  BASEMAP_SOURCE,
  IMAGERY_SOURCE,
  DEM_SOURCE,
  TERRAIN_SOURCE,
  CONTOUR_SOURCE,
]);

export type BaseLayer = "map" | "satellite";

export interface StyleOptions {
  dark: boolean;
  base: BaseLayer;
  /** Hillshade (and 3D terrain while tilted). */
  terrain: boolean;
  /** Terrain elevation while the map is tilted. */
  terrain3d: boolean;
  /** Tile URL of the contour lines (maplibre-contour protocol); undefined = no contours. */
  contoursUrl?: string | undefined;
  /** WebGL runs on the CPU: skip what costs the most there (see `lighten`). */
  lite?: boolean;
}

/**
 * Mapterhorn merges ~20 elevation sources in our region; the full list with licences is in
 * docs/data-sources/terrain.md (linked), the publishers are named here.
 */
export const TERRAIN_ATTRIBUTION =
  'Relief: <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a> ' +
  "(AHN, Digitaal Vlaanderen, SPW, ACT, " +
  '<a href="https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/terrain.md" target="_blank" rel="noopener">GeoBasis-DE / Länder</a>, ' +
  "Copernicus GLO-30 © DLR, Airbus)";

const IMAGERY_ATTRIBUTION =
  'Aerial imagery: national and state mapping agencies (<a href="https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/imagery.md" target="_blank" rel="noopener">sources</a>)';

function buildings3d(dark: boolean, satellite: boolean): LayerSpecification {
  return {
    id: BUILDINGS_3D_LAYER,
    type: "fill-extrusion",
    source: BASEMAP_SOURCE,
    "source-layer": "buildings",
    minzoom: 14,
    filter: ["in", ["get", "kind"], ["literal", ["building", "building_part"]]],
    layout: { visibility: "none" },
    paint: {
      // over aerial photos light and translucent, so the roofs' surroundings stay visible
      "fill-extrusion-color": satellite ? "#e4e0d8" : dark ? "#2b3038" : "#d6d3cd",
      // OSM height / building:levels via Protomaps; unknown buildings get a plausible 8 m
      // outlines that have building:parts are drawn flat (see buildings3d.ts)
      "fill-extrusion-height": [
        "case",
        ["boolean", ["feature-state", "hasParts"], false],
        0,
        ["coalesce", ["get", "height"], 8],
      ],
      "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
      "fill-extrusion-opacity": satellite ? 0.75 : 0.85,
    },
  };
}

function hillshade(dark: boolean, satellite: boolean): LayerSpecification {
  return {
    id: HILLSHADE_LAYER,
    type: "hillshade",
    source: DEM_SOURCE,
    paint: {
      "hillshade-method": "multidirectional",
      "hillshade-exaggeration": satellite ? 0.35 : dark ? 0.45 : 0.5,
      "hillshade-shadow-color": dark || satellite ? "rgba(0, 0, 0, 0.55)" : "rgba(64, 52, 32, 0.5)",
      "hillshade-highlight-color": dark ? "rgba(255, 255, 255, 0.07)" : "rgba(255, 255, 255, 0.35)",
      "hillshade-accent-color": dark ? "rgba(0, 0, 0, 0.35)" : "rgba(64, 52, 32, 0.3)",
    },
  };
}

function contourLayers(dark: boolean, satellite: boolean): LayerSpecification[] {
  const color = satellite ? "rgba(255,255,255,0.55)" : dark ? "#8a7a62" : "#a0835a";
  return [
    {
      id: "owm-contour-lines",
      type: "line",
      source: CONTOUR_SOURCE,
      "source-layer": "contours",
      minzoom: 11,
      paint: {
        "line-color": color,
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 11, 0.25, 14, 0.55],
        // level 1 = every 5th line (index contour)
        "line-width": ["match", ["get", "level"], 1, 1.1, 0.5],
      },
    },
    {
      id: "owm-contour-labels",
      type: "symbol",
      source: CONTOUR_SOURCE,
      "source-layer": "contours",
      minzoom: 13,
      filter: [">", ["get", "level"], 0],
      layout: {
        "symbol-placement": "line",
        "text-field": ["concat", ["number-format", ["get", "ele"], {}], " m"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 10,
        "text-max-angle": 25,
        "symbol-spacing": 400,
      },
      paint: {
        "text-color": satellite ? "#ffffff" : color,
        "text-halo-color": satellite ? "rgba(0,0,0,0.6)" : dark ? "#111418" : "#ffffff",
        "text-halo-width": 1.2,
      },
    },
  ];
}

function imageryLayer(): LayerSpecification {
  return {
    id: IMAGERY_LAYER,
    type: "raster",
    source: IMAGERY_SOURCE,
    // Below z11 there is no imagery (see apps/places/src/imagery.ts): the dark basemap shows
    paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 11, 0.6, 12, 1] },
  };
}

/**
 * Hybrid look over aerial imagery: no area fills or building outlines, roads as light
 * translucent lines, labels from the dark flavour (light text with a dark halo).
 */
function forSatellite(layer: LayerSpecification): LayerSpecification | undefined {
  const id = layer.id;
  if (id === "buildings" || id.startsWith("roads_tunnels_")) return undefined;
  if (layer.type === "symbol") {
    // labels: white on a dark halo; POIs keep their category colours
    const poi = id === "pois" || id === "roads_shields";
    return {
      ...layer,
      paint: {
        ...layer.paint,
        ...(poi ? {} : { "text-color": id.startsWith("water") ? "#cfe8ff" : "#ffffff" }),
        "text-halo-color": "rgba(0, 0, 0, 0.75)",
        "text-halo-width": 1.5,
      },
    };
  }
  if (layer.type !== "line" || !id.startsWith("roads_") || id === "roads_rail") return layer;
  if (id.includes("casing")) return undefined;
  const color = id.includes("highway")
    ? "rgba(255, 214, 120, 0.75)"
    : id.includes("major")
      ? "rgba(255, 240, 210, 0.6)"
      : "rgba(255, 255, 255, 0.4)";
  return { ...layer, paint: { ...layer.paint, "line-color": color } };
}

/**
 * MapLibre's style diff ignores a missing `minzoom`, so going back from the lite style would
 * keep its zoom limits: the normal style has to state them.
 */
function explicitZoomRange(layer: LayerSpecification): LayerSpecification {
  return layer.id.startsWith("landuse") ? { ...layer, minzoom: layer.minzoom ?? 0 } : layer;
}

/**
 * Measured on software WebGL: polygons are the bottleneck. Their antialiased outlines and the
 * many small land-use areas of zoomed-out tiles took the map from about 10 to 30 frames/s.
 */
function lighten(layer: LayerSpecification): LayerSpecification {
  if (layer.type !== "fill") return layer;
  const paint = { ...layer.paint, "fill-antialias": false };
  if (!layer.id.startsWith("landuse")) return { ...layer, paint };
  // forests and parks carry the look of the map, so they stay a zoom level longer
  const from = layer.id === "landuse_park" ? 10 : 11;
  return { ...layer, paint, minzoom: Math.max(layer.minzoom ?? 0, from) };
}

export function buildStyle(options: StyleOptions): StyleSpecification {
  const { dark, base, terrain, terrain3d, contoursUrl, lite } = options;
  const satellite = base === "satellite";
  const origin = window.location.origin;
  // over imagery the dark flavour's labels (light text, dark halo) read best
  const flavorDark = dark || satellite;
  const sources: Record<string, SourceSpecification> = {
    [BASEMAP_SOURCE]: {
      type: "vector",
      url: `pmtiles://${origin}/tiles/basemap.pmtiles`,
      attribution:
        '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    },
  };
  let baseLayers = layers(BASEMAP_SOURCE, namedFlavor(flavorDark ? "dark" : "light"), {
    lang: language,
  });
  const ground: LayerSpecification[] = [];
  if (satellite) {
    sources[IMAGERY_SOURCE] = {
      type: "raster",
      tiles: [`${origin}/api/places/v1/imagery/{z}/{x}/{y}`],
      tileSize: 256,
      minzoom: 11,
      maxzoom: 19,
      bounds: [...REGION_BOUNDS[0], ...REGION_BOUNDS[1]],
      attribution: IMAGERY_ATTRIBUTION,
    };
    ground.push(imageryLayer());
    baseLayers = baseLayers.flatMap((l) => forSatellite(l) ?? []);
  }
  baseLayers = baseLayers.map(lite ? lighten : explicitZoomRange);
  const dem = (): SourceSpecification => ({
    type: "raster-dem",
    url: `pmtiles://${origin}/tiles/terrain.pmtiles`,
    encoding: "terrarium",
    tileSize: 512,
    attribution: TERRAIN_ATTRIBUTION,
  });
  if (terrain) sources[DEM_SOURCE] = dem();
  if (terrain3d) sources[TERRAIN_SOURCE] = dem();
  if (terrain) ground.push(hillshade(flavorDark, satellite));
  if (contoursUrl) {
    sources[CONTOUR_SOURCE] = {
      type: "vector",
      tiles: [contoursUrl],
      maxzoom: 15,
      attribution: TERRAIN_ATTRIBUTION,
    };
    ground.push(...contourLayers(flavorDark, satellite));
  }
  const style: StyleSpecification = {
    version: 8,
    glyphs: `${origin}/map-assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/map-assets/sprites/v4/${flavorDark ? "dark" : "light"}`,
    sources,
    // extruded buildings halve the frame rate on the CPU; the lite map stays flat there
    layers: lite
      ? insertAfter(baseLayers, LAST_GROUND_LAYER, ground)
      : withBuildings3d(
          insertAfter(baseLayers, LAST_GROUND_LAYER, ground),
          flavorDark && !satellite,
          satellite,
        ),
  };
  if (terrain3d) style.terrain = { source: TERRAIN_SOURCE, exaggeration: 1.3 };
  return style;
}

function insertAfter(
  list: LayerSpecification[],
  id: string,
  extra: LayerSpecification[],
): LayerSpecification[] {
  if (!extra.length) return list;
  const index = list.findIndex((l) => l.id === id);
  const out = [...list];
  out.splice(index >= 0 ? index + 1 : 1, 0, ...extra);
  return out;
}

/** Extruded buildings above roads and below all labels (and below our overlays). */
function withBuildings3d(
  base: LayerSpecification[],
  dark: boolean,
  satellite: boolean,
): LayerSpecification[] {
  const labels = base.findIndex((l) => l.id === LABELS_START_LAYER);
  const out = [...base];
  out.splice(labels >= 0 ? labels : out.length, 0, buildings3d(dark, satellite));
  return out;
}

/**
 * When the style is rebuilt (light/dark, map/satellite, terrain), keep our own overlay
 * sources and layers (traffic, routes, …). Overlay layers carry
 * `metadata["owm:below-labels"]` if they belong under the labels.
 */
export function carryOverOverlays(
  previous: StyleSpecification | undefined,
  next: StyleSpecification,
): StyleSpecification {
  if (!previous) return next;
  const sources = { ...next.sources };
  for (const [id, source] of Object.entries(previous.sources)) {
    if (!STYLE_SOURCES.has(id)) sources[id] = source;
  }
  const overlays = previous.layers.filter(
    (l) => "source" in l && typeof l.source === "string" && !STYLE_SOURCES.has(l.source),
  );
  const below = overlays.filter((l) => isBelowLabels(l));
  const above = overlays.filter((l) => !isBelowLabels(l));
  const labelIndex = next.layers.findIndex((l) => l.id === LABELS_START_LAYER);
  const base = [...next.layers];
  if (labelIndex >= 0) base.splice(labelIndex, 0, ...below);
  else base.push(...below);
  return { ...next, sources, layers: [...base, ...above] };
}

function isBelowLabels(layer: LayerSpecification): boolean {
  const meta = layer.metadata as Record<string, unknown> | undefined;
  return meta?.["owm:below-labels"] === true;
}
