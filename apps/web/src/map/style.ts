import { layers, namedFlavor } from "@protomaps/basemaps";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { language } from "../lib/i18n.ts";

/** Layer that our overlays (traffic, routes) are inserted below, so labels stay readable. */
export const LABELS_START_LAYER = "roads_labels_minor";

export const BASEMAP_SOURCE = "protomaps";

/** 3D buildings; shown only while the map is tilted (see MapView). */
export const BUILDINGS_3D_LAYER = "owm-buildings-3d";

function buildings3d(dark: boolean): LayerSpecification {
  return {
    id: BUILDINGS_3D_LAYER,
    type: "fill-extrusion",
    source: BASEMAP_SOURCE,
    "source-layer": "buildings",
    minzoom: 14,
    filter: ["in", ["get", "kind"], ["literal", ["building", "building_part"]]],
    layout: { visibility: "none" },
    paint: {
      "fill-extrusion-color": dark ? "#2b3038" : "#d6d3cd",
      // OSM height / building:levels via Protomaps; unknown buildings get a plausible 8 m
      // outlines that have building:parts are drawn flat (see buildings3d.ts)
      "fill-extrusion-height": [
        "case",
        ["boolean", ["feature-state", "hasParts"], false],
        0,
        ["coalesce", ["get", "height"], 8],
      ],
      "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
      "fill-extrusion-opacity": 0.85,
    },
  };
}

export function buildStyle(dark: boolean): StyleSpecification {
  const origin = window.location.origin;
  return {
    version: 8,
    glyphs: `${origin}/map-assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/map-assets/sprites/v4/${dark ? "dark" : "light"}`,
    sources: {
      [BASEMAP_SOURCE]: {
        type: "vector",
        url: `pmtiles://${origin}/tiles/basemap.pmtiles`,
        attribution:
          '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      },
    },
    layers: withBuildings3d(
      layers(BASEMAP_SOURCE, namedFlavor(dark ? "dark" : "light"), { lang: language }),
      dark,
    ),
  };
}

/** Extruded buildings above roads and below all labels (and below our overlays). */
function withBuildings3d(base: LayerSpecification[], dark: boolean): LayerSpecification[] {
  const labels = base.findIndex((l) => l.id === LABELS_START_LAYER);
  const out = [...base];
  out.splice(labels >= 0 ? labels : out.length, 0, buildings3d(dark));
  return out;
}

/**
 * When the basemap style is swapped (light/dark), keep our own sources and layers.
 * Overlay layers carry `metadata["owm:below-labels"]` if they belong under the labels.
 */
export function carryOverOverlays(
  previous: StyleSpecification | undefined,
  next: StyleSpecification,
): StyleSpecification {
  if (!previous) return next;
  const sources = { ...next.sources };
  for (const [id, source] of Object.entries(previous.sources)) {
    if (id !== BASEMAP_SOURCE) sources[id] = source;
  }
  const overlays = previous.layers.filter((l) => "source" in l && l.source !== BASEMAP_SOURCE);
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
