import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  Map as MapLibreMap,
  SourceSpecification,
  StyleSpecification,
} from "maplibre-gl";
import { regionBoxes } from "../../../../packages/shared/src/served-region.ts";
import { desktopCameraBounds } from "../config.ts";
import { savesData, slowConnection } from "../lib/http.ts";
import { language, t } from "../lib/i18n.ts";
import { legalPage } from "../lib/legal.ts";
import { servedRegion } from "../lib/servedRegion.ts";
import { basemapLayers, TRACKS } from "./basemap/layers.ts";
import { DARK, WARM_LIGHT } from "./basemap/palette.ts";
import { POI_LAYERS } from "./basemap/pois.ts";
import { NEUTRAL, shieldLayers, shieldTileLayerId, shieldTileLayers } from "./basemap/shields.ts";
import { SPRITE_VERSION } from "./basemap/sprite-version.ts";
import { TRANSIT_SOURCE, transitLayers, transitPois } from "./transitLayer.ts";

/** Layer that our overlays (traffic, routes) are inserted below, so labels stay readable. */
export const LABELS_START_LAYER = "water_waterway_label";

export const BASEMAP_SOURCE = "protomaps";
export const BASEMAP_PATH = "/tiles/basemap.pmtiles";
/** The road number shields' own tiles (`StyleOptions.shields`). */
export const SHIELD_TILES_SOURCE = "owm-shields";
/**
 * The whole world at zoom 0–8 (~560 MB): the globe view, and what is drawn beyond the region
 * (our basemap covers only the region).
 */
const WORLD_SOURCE = "protomaps-world";
/** From this zoom the region's own tiles take over. */
const WORLD_MAX_ZOOM = 6;
/** Aerial imagery through the places service (ADR 0005). */
export const IMAGERY_SOURCE = "owm-imagery";
export const IMAGERY_LAYER = "owm-imagery";
/** Coarse local colours for yards, fields and roofs under the tilted map. */
export const GROUND_LAYER = "owm-ground";
export const GROUND_FROM = 16.5;
export const GROUND_MIN_ZOOM = 15;
/** Terrain (Mapterhorn, terrarium-encoded): hillshade + 3D terrain. */
export const DEM_SOURCE = "owm-dem";
/** Same tiles for the 3D terrain (MapLibre renders better with separate sources). */
export const TERRAIN_SOURCE = "owm-terrain";
export const HILLSHADE_LAYER = "owm-hillshade";
export const CONTOUR_SOURCE = "owm-contours";

/** 3D buildings; shown only while the map is tilted (see MapView). */
export const BUILDINGS_3D_LAYER = "owm-buildings-3d";
/** At z14 whole neighbourhoods are merged into one multipolygon per height.
 * Keep those on the ground until the tiles distinguish individual buildings. */
export const SKYLINE_METRES = 24;
export const CANOPY_LAYER = "owm-canopy";

/** Layers of the base style are drawn over these: imagery and hillshade go right above. */
const LAST_GROUND_LAYER = "landuse_pier";

/** Our own OSM layers (scripts/data/build-overlays.sh): hiking/cycling routes, indoor. */
export const OVERLAY_SOURCE = "owm-overlays";
export const INDOOR_LAYERS = ["owm-indoor-fill", "owm-indoor-line", "owm-indoor-labels"];
/** Dims the map under a floor plan off the ground floor; IndoorLevels switches it on. */
export const INDOOR_DIM_LAYER = "owm-indoor-dim";
/** All floors, invisible: what the floor picker finds in view. */
export const INDOOR_HIT_LAYER = "owm-indoor-hit";

/** Sources that belong to the style itself (rebuilt by buildStyle, not carried over). */
export const STYLE_SOURCES = new Set([
  BASEMAP_SOURCE,
  SHIELD_TILES_SOURCE,
  WORLD_SOURCE,
  IMAGERY_SOURCE,
  DEM_SOURCE,
  TERRAIN_SOURCE,
  CONTOUR_SOURCE,
  OVERLAY_SOURCE,
  TRANSIT_SOURCE,
]);

export type BaseLayer = "map" | "satellite";

export interface StyleOptions {
  dark: boolean;
  base: BaseLayer;
  /** Hillshade (and 3D terrain while tilted). */
  terrain: boolean;
  /** Show buildings in 3D and raise the terrain if selected. */
  tilted: boolean;
  /** Clear the sightline to the next turn while driving. */
  driving3d?: boolean;
  /** Tile URL of the contour lines (maplibre-contour protocol); undefined = no contours. */
  contoursUrl?: string | undefined;
  /** WebGL runs on the CPU: skip what costs the most there (see `lighten`). */
  lite?: boolean;
  /** Waymarked route networks on the map. */
  hiking?: boolean;
  cycling?: boolean;
  /** Rooms and corridors at high zoom (one level at a time, see IndoorLevels). */
  indoor?: boolean;
  /** Public transport lines and stations, over a dimmed map (transitLayer.ts). */
  transit?: boolean;
  /** Aerial photos of an earlier year (NL), 0/undefined = current. */
  imageryYear?: number;
  /** Globe projection: zoomed out, the world beyond the region is drawn too. */
  globe?: boolean;
  /**
   * Where tiles, fonts and sprites are fetched from, and the language of the labels. The web
   * app leaves both out (its own origin and language); the export for the Android app
   * (scripts/export-native-style.ts) sets them.
   */
  origin?: string;
  lang?: string;
}

/**
 * Below WORLD_MAX_ZOOM every basemap layer is drawn from the world archive instead (same
 * Protomaps schema, same look), each copy right below its original so the order stays.
 */
function withWorld(list: LayerSpecification[]): LayerSpecification[] {
  const out: LayerSpecification[] = [];
  for (const layer of list) {
    if (!("source" in layer) || layer.source !== BASEMAP_SOURCE) {
      out.push(layer);
      continue;
    }
    if ((layer.minzoom ?? 0) < WORLD_MAX_ZOOM)
      out.push({
        ...layer,
        id: `world-${layer.id}`,
        source: WORLD_SOURCE,
        maxzoom: Math.min(layer.maxzoom ?? 24, WORLD_MAX_ZOOM),
      } as LayerSpecification);
    out.push({ ...layer, minzoom: Math.max(layer.minzoom ?? 0, WORLD_MAX_ZOOM) });
  }
  return out;
}

/** The colours of the waymarked routes, on the light and the dark map. */
export const ROUTE_KINDS = {
  hiking: { routes: ["hiking", "foot"], color: "#c2410c", dark: "#fb923c" },
  cycling: { routes: ["bicycle", "mtb"], color: "#7c3aed", dark: "#c4b5fd" },
} as const;

/** Line width by network: international/national thick, local thin. */
export const NETWORK_WIDTHS = { long: 2.4, regional: 1.8, local: 1.2 };
const NETWORK_WIDTH = (scale: number): ExpressionSpecification => [
  "*",
  scale,
  [
    "match",
    ["get", "network"],
    ["iwn", "icn", "nwn", "ncn"],
    NETWORK_WIDTHS.long,
    ["rwn", "rcn"],
    NETWORK_WIDTHS.regional,
    NETWORK_WIDTHS.local,
  ],
];

function routeLayers(kind: keyof typeof ROUTE_KINDS, dark: boolean): LayerSpecification[] {
  const { routes, color, dark: darkColor } = ROUTE_KINDS[kind];
  const filter: FilterSpecification = ["in", ["get", "route"], ["literal", routes]];
  return [
    {
      id: `owm-routes-${kind}`,
      type: "line",
      source: OVERLAY_SOURCE,
      "source-layer": "routes",
      filter,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": dark ? darkColor : color,
        "line-opacity": 0.8,
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          NETWORK_WIDTH(0.8),
          12,
          NETWORK_WIDTH(1.5),
          16,
          NETWORK_WIDTH(2.5),
        ],
      },
    },
    {
      id: `owm-routes-${kind}-labels`,
      type: "symbol",
      source: OVERLAY_SOURCE,
      "source-layer": "routes",
      filter,
      minzoom: 11,
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "ref"], ["get", "name"]],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
        "symbol-spacing": 350,
        "text-max-angle": 30,
      },
      paint: {
        "text-color": dark ? darkColor : color,
        "text-halo-color": dark ? "#111418" : "#ffffff",
        "text-halo-width": 1.5,
      },
    },
  ];
}

/** Colours of the junction number boxes (images made by MapView when the style asks). */
export const JUNCTION_COLORS: Record<string, string> = {
  "owm-junction-cycling": ROUTE_KINDS.cycling.color,
  "owm-junction-hiking": ROUTE_KINDS.hiking.color,
};

/**
 * Numbered junctions of the node networks (knooppunten, Knotenpunkte): a number in a box in
 * the network's colour, as on the signposts. Above the route lines.
 */
function junctionLayer(kind: keyof typeof ROUTE_KINDS): LayerSpecification {
  return {
    id: `owm-junctions-${kind}`,
    type: "symbol",
    source: OVERLAY_SOURCE,
    "source-layer": "junctions",
    filter: ["==", ["get", "network"], kind],
    minzoom: 11,
    layout: {
      "text-field": ["get", "ref"],
      "text-font": ["Noto Sans Medium"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 15, 13],
      "icon-image": `owm-junction-${kind}`,
      "icon-text-fit": "both",
      "icon-text-fit-padding": [2, 4, 2, 4],
      "text-allow-overlap": false,
      "symbol-sort-key": 0,
    },
    paint: { "text-color": "#ffffff" },
  };
}

/**
 * Rooms, areas and corridors; IndoorLevels sets which level is shown. Each kind has its own
 * colour, apart from the ground: corridors lighter than the rooms, areas (platforms, waiting
 * areas) bluish; a whole floor's outline (`indoor=level`) is only a line.
 */
function indoorLayers(dark: boolean): LayerSpecification[] {
  const level: FilterSpecification = ["==", ["get", "level"], "0"];
  return [
    {
      id: INDOOR_DIM_LAYER,
      type: "background",
      minzoom: 17,
      layout: { visibility: "none" },
      paint: {
        "background-color": dark ? "#1d2025" : "#f3eee4",
        "background-opacity": dark ? 0.6 : 0.7,
      },
    },
    {
      id: INDOOR_HIT_LAYER,
      type: "fill",
      source: OVERLAY_SOURCE,
      "source-layer": "indoor",
      minzoom: 17,
      paint: { "fill-opacity": 0 },
    },
    {
      id: "owm-indoor-fill",
      type: "fill",
      source: OVERLAY_SOURCE,
      "source-layer": "indoor",
      minzoom: 17,
      filter: ["all", level, ["==", ["geometry-type"], "Polygon"]],
      paint: {
        "fill-color": [
          "match",
          ["get", "indoor"],
          "corridor",
          dark ? "#454c58" : "#ffffff",
          "area",
          dark ? "#2e3f52" : "#dce8f4",
          "level",
          "rgba(0, 0, 0, 0)",
          dark ? "#4a4031" : "#f1e3cc",
        ],
        "fill-outline-color": dark ? "#6b7280" : "#a8a29e",
      },
    },
    {
      id: "owm-indoor-line",
      type: "line",
      source: OVERLAY_SOURCE,
      "source-layer": "indoor",
      minzoom: 17,
      filter: level,
      paint: { "line-color": dark ? "#9ca3af" : "#78716c", "line-width": 1 },
    },
    {
      id: "owm-indoor-labels",
      type: "symbol",
      source: OVERLAY_SOURCE,
      "source-layer": "indoor",
      minzoom: 18,
      filter: level,
      layout: {
        "text-field": ["coalesce", ["get", "name"], ["get", "ref"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
      },
      paint: {
        "text-color": dark ? "#e5e7eb" : "#44403c",
        "text-halo-color": dark ? "#111418" : "#ffffff",
        "text-halo-width": 1.2,
      },
    },
  ];
}

/**
 * Mapterhorn merges the elevation models of about 70 publishers. The legal page names each with its
 * licence and has the notice Copernicus asks for (scripts/data/terrain-credits.ts).
 */
export const terrainAttribution = (): string =>
  `${t("attrRelief")} <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>, ` +
  `Copernicus © DLR, Airbus (<a href="${legalPage("legal-notice")}#terrain" target="_blank" rel="noopener">${t("attrSources")}</a>)`;

/** Names every publisher of the aerial photos with the licence (the legal notice doesn't). */
export const IMAGERY_SOURCES =
  "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/imagery.md";

// the Copernicus source note ends attrImagery and wants the year
const imageryAttribution = (): string =>
  `${t("attrImagery")} (${new Date().getFullYear()}) (<a href="${IMAGERY_SOURCES}" target="_blank" rel="noopener">${t("attrSources")}</a>)`;

/** The service expects the zoom of a map with 256 px photos. For 3D
 * colours use the widest tile we draw to include every possible publisher. */
export function imageryPublishers(map: MapLibreMap, ground: boolean, tilted: boolean) {
  const b = map.getBounds();
  // Round outwards. A very close view mustn't collapse onto a line outside
  // the coverage of the publisher whose photos are on screen.
  const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v, i) =>
    ((i < 2 ? Math.floor : Math.ceil)(v * 100) / 100).toFixed(2),
  );
  const zoom = ground ? GROUND_MIN_ZOOM - 1 : Math.floor(map.getZoom());
  return `/api/places/v1/imagery/sources?bbox=${bbox.join(",")}&zoom=${zoom}${ground ? "&ground=1" : tilted ? "&tilted=1" : ""}`;
}

// Sun from just north of west. buildingLayer shifts its ground shadows the opposite way.
const SUN_AZIMUTH = 285;

function buildings3d(
  { dark, base, driving3d, tilted }: StyleOptions,
  detailed: boolean,
): LayerSpecification {
  const satellite = base === "satellite";
  // owmHeight is the worker's local estimate. A mapped height always wins.
  const height: ExpressionSpecification = detailed
    ? ["coalesce", ["get", "height"], ["get", "owmHeight"], ["feature-state", "borderHeight"], 8]
    : ["coalesce", ["get", "height"], 8];
  return {
    id: BUILDINGS_3D_LAYER,
    type: "fill-extrusion",
    source: BASEMAP_SOURCE,
    "source-layer": "buildings",
    minzoom: 14,
    filter: detailed
      ? [
          "any",
          ["==", ["get", "kind"], "building_part"],
          [
            "all",
            ["==", ["get", "kind"], "building"],
            [
              "any",
              [">=", ["zoom"], 15],
              [">=", ["coalesce", ["get", "height"], 0], SKYLINE_METRES],
            ],
          ],
        ]
      : ["in", ["get", "kind"], ["literal", ["building", "building_part"]]],
    layout: { visibility: tilted ? "visible" : "none" },
    paint: {
      // over aerial photos light and translucent, so the roofs' surroundings stay visible
      // Full 3D chooses materials in the vertex shader. One day/night
      // colour avoids evaluating and uploading another attribute per vertex.
      "fill-extrusion-color": detailed
        ? dark
          ? "#405570"
          : "#dbe4ed"
        : satellite
          ? "#e4e0d8"
          : [
              "interpolate",
              ["linear"],
              height,
              5,
              dark ? "#293747" : "#f4ede2",
              18,
              dark ? "#405570" : "#dbe4ed",
              55,
              dark ? "#587696" : "#acc9df",
            ],
      // outlines that have building:parts are drawn flat (see buildings3d.ts)
      "fill-extrusion-height": [
        "case",
        ["boolean", ["feature-state", "hasParts"], false],
        0,
        height,
      ],
      "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
      // At exactly 1 MapLibre can write depth and colour in a single pass. Keep the
      // translucent style for aerial photos and the fallback if the models didn't load.
      "fill-extrusion-opacity": detailed ? 1 : driving3d ? 0.7 : satellite ? 0.75 : 0.9,
      // Replace the usual floor-to-roof gradient with a fade around the vehicle.
      ...(detailed && driving3d && { "fill-extrusion-vertical-gradient": false }),
      ...(tilted && { "fill-extrusion-opacity-transition": { duration: 0 } }),
    },
  };
}

/** Rails are pairs of steel strips on one continuous bed. Keep tunnels on the
 * schematic line layer and never give abandoned or proposed ways a track. */
function transport(dark: boolean, terrain: boolean): LayerSpecification {
  return {
    id: "owm-transport-3d",
    type: "fill-extrusion",
    source: BASEMAP_SOURCE,
    "source-layer": "roads",
    minzoom: 16,
    filter: [
      "all",
      ["==", ["geometry-type"], "LineString"],
      ["!", ["has", "is_tunnel"]],
      [
        "any",
        terrain ? ["all", TRACKS, ["!=", ["get", "kind_detail"], "tram"]] : TRACKS,
        ["==", ["get", "kind_detail"], "pier"],
        [
          "all",
          ["has", "is_bridge"],
          // On terrain we keep the guardrails from z17. Tying the filter
          // to this state also rebuilds the track mesh on a terrain change.
          ["any", [">=", ["zoom"], 17], ["!", ["boolean", ["global-state", "owmTerrain"], false]]],
          ["in", ["get", "kind"], ["literal", ["path", "minor_road", "major_road", "highway"]]],
        ],
      ],
    ],
    paint: { "fill-extrusion-color": dark ? "#33475a" : "#827e78", "fill-extrusion-height": 1 },
  };
}

function landscape({ dark, driving3d }: StyleOptions, garden: boolean): LayerSpecification {
  const areas: FilterSpecification = [
    "any",
    ["in", ["get", "kind"], ["literal", ["wood", "forest", "scrub"]]],
    [
      "all",
      [">=", ["zoom"], 16],
      ["in", ["get", "kind"], ["literal", ["platform", "pitch", "pier"]]],
    ],
  ];
  return {
    id: CANOPY_LAYER,
    type: "fill-extrusion",
    source: BASEMAP_SOURCE,
    "source-layer": "landuse",
    minzoom: 15,
    // Exclude residential polygons before MapLibre decodes their geometry.
    filter: garden
      ? [
          "any",
          areas,
          [
            "all",
            [">=", ["zoom"], 17],
            [
              "in",
              ["get", "kind"],
              [
                "literal",
                ["residential", "park", "garden", "allotments", "cemetery", "village_green"],
              ],
            ],
          ],
        ]
      : areas,
    paint: {
      "fill-extrusion-color": dark ? "#2a5143" : "#689b55",
      "fill-extrusion-height": 8,
      ...(driving3d && { "fill-extrusion-vertical-gradient": false }),
    },
  };
}

/** The native export uses the same sources, zoom gates, exclusions and depth
 * order. Its existing terrain viewer also reads these layers from the APK. */
export function modelLayers(options: StyleOptions, garden: boolean): LayerSpecification[] {
  return [
    landscape(options, garden),
    buildings3d(options, true),
    transport(options.dark, options.terrain),
  ];
}

/** Tint the land below the water, roads and labels with the same elevations the hillshade uses. */
function relief(dark: boolean): LayerSpecification {
  return {
    id: "owm-relief",
    type: "color-relief",
    source: DEM_SOURCE,
    paint: {
      "color-relief-color": [
        "interpolate",
        ["linear"],
        ["elevation"],
        150,
        "rgba(151,192,109,0)",
        700,
        "rgba(113,169,94,.19)",
        1400,
        "rgba(93,143,96,.38)",
        1900,
        "rgba(193,175,144,.42)",
        2400,
        "rgba(161,167,174,.56)",
        3000,
        "rgba(231,239,250,.8)",
      ],
      "color-relief-opacity": dark ? 0.21 : 1,
    },
  };
}

function hillshade(dark: boolean, satellite: boolean, detailed3d: boolean): LayerSpecification {
  return {
    id: HILLSHADE_LAYER,
    type: "hillshade",
    source: DEM_SOURCE,
    // Basic shading at 30° leaves level ground untinted. At night the standard method
    // brings out the ridges without losing the detail on the shaded side.
    paint: detailed3d
      ? {
          "hillshade-method": dark ? "standard" : "basic",
          "hillshade-illumination-anchor": "map",
          "hillshade-illumination-direction": SUN_AZIMUTH,
          "hillshade-illumination-altitude": 30,
          "hillshade-exaggeration": dark ? 0.55 : 0.23,
          "hillshade-shadow-color": dark ? "rgba(16,21,34,.45)" : "rgba(39,70,111,.58)",
          "hillshade-highlight-color": dark ? "rgba(149,200,255,.52)" : "rgba(255,244,218,.72)",
          "hillshade-accent-color": "rgba(16,28,47,.3)",
        }
      : {
          "hillshade-method": "multidirectional",
          "hillshade-exaggeration": satellite ? 0.35 : dark ? 0.45 : 0.5,
          "hillshade-shadow-color":
            dark || satellite ? "rgba(0, 0, 0, 0.55)" : "rgba(64, 52, 32, 0.5)",
          "hillshade-highlight-color": dark
            ? "rgba(255, 255, 255, 0.07)"
            : "rgba(255, 255, 255, 0.35)",
          "hillshade-accent-color": dark ? "rgba(0, 0, 0, 0.35)" : "rgba(64, 52, 32, 0.3)",
        },
  };
}

export const contourColor = (dark: boolean, satellite: boolean): string =>
  satellite ? "rgba(255,255,255,0.55)" : dark ? "#8a7a62" : "#a0835a";

function contourLayers(dark: boolean, satellite: boolean): LayerSpecification[] {
  const color = contourColor(dark, satellite);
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

/**
 * Below this map zoom there is no imagery (apps/places/src/imagery.ts): the normal map shows.
 * Up to about 10.5 the tiles are a Sentinel-2 mosaic, from there aerial photos.
 */
export const IMAGERY_FROM = 5;

export function imagerySource(
  origin: string,
  satellite: boolean,
  imageryYear?: number,
): SourceSpecification {
  return {
    type: "raster",
    // ?v: browsers keep tiles for days; bump it when what a tile URL returns changes
    // (v2: the Sentinel-2 overview below tile zoom 12, where there were photos before;
    // v3: at state borders the neighbours' photos stacked in, where the tiles were white;
    // v4: Portugal's photos of 2025 instead of 2018, the Faroes; v5: Italy; v7 and history v4: partial surveys and WorldCover;
    // v8 and history v5: Saarland and a wider Sentinel-2 overview,
    // v11 and history v6: WorldCover in Armenia and Georgia)
    tiles: [
      satellite && imageryYear
        ? `${origin}/api/places/v1/imagery/history/${imageryYear}/{z}/{x}/{y}?v=6`
        : `${origin}/api/places/v1/imagery/{z}/{x}/{y}?v=11${!satellite ? "&ground=1" : ""}`,
    ],
    // Match the vector tile size and level of detail. Raster zoom rounds
    // up at 16.5, so z17 photos are ready for the first z17 meshes.
    // Coarser tiles can still tint distant ground towards the horizon.
    tileSize: satellite ? 256 : 512,
    minzoom: satellite ? IMAGERY_FROM + 1 : GROUND_MIN_ZOOM,
    maxzoom: satellite ? 19 : 17,
    // zoomed out, the Sentinel-2 overview fills the camera's whole range (desktop)
    bounds: desktopCameraBounds().flat() as [number, number, number, number],
    attribution: imageryAttribution(),
  };
}

/** Optional local colour beneath the tilted map on the web and on Android. */
export function groundLayer(dark: boolean): Extract<LayerSpecification, { type: "raster" }> {
  return {
    id: GROUND_LAYER,
    type: "raster",
    source: IMAGERY_SOURCE,
    minzoom: GROUND_FROM,
    paint: {
      "raster-opacity": [
        "interpolate",
        ["linear"],
        ["zoom"],
        GROUND_FROM,
        0,
        16.95,
        dark ? 0.26 : 0.46,
        19,
        dark ? 0.16 : 0.3,
      ],
      "raster-brightness-min": dark ? 0.025 : 0.084,
      "raster-brightness-max": dark ? 0.4 : 0.98,
      "raster-saturation": 0.2,
      "raster-fade-duration": 0,
    },
  };
}

function imageryLayer(): LayerSpecification {
  return { id: IMAGERY_LAYER, type: "raster", source: IMAGERY_SOURCE, minzoom: IMAGERY_FROM };
}

/** Whether a style value reads the zoom anywhere. */
const readsZoom = (v: unknown) => JSON.stringify(v ?? null).includes('["zoom"]');

/**
 * `below` under IMAGERY_FROM, `over` from it: a `step` on the zoom, or, where one of them is a
 * curve over the zoom already (MapLibre allows the zoom only at the top), that curve with the
 * other value added as its last or first stop, or cut off where it is still constant. Other
 * pairs aren't needed yet.
 */
function switchAtImagery(below: unknown, over: unknown, what: string): unknown {
  const z = IMAGERY_FROM;
  const curve = (v: unknown): v is unknown[] =>
    Array.isArray(v) &&
    ((v[0] === "interpolate" && JSON.stringify(v[2]) === '["zoom"]') ||
      (v[0] === "step" && JSON.stringify(v[1]) === '["zoom"]'));
  // the stop inputs: after the head (["interpolate", type, zoom] or ["step", zoom, first])
  const inputs = (v: unknown[]) => v.slice(3).filter((_, i) => i % 2 === 0) as number[];
  if (!readsZoom(below) && !readsZoom(over)) return ["step", ["zoom"], below, z, over];
  if (curve(below) && !readsZoom(over) && Math.max(...inputs(below)) < z) {
    if (below[0] === "step") return [...below, z, over];
    // an interpolation can't jump: its last value up to just below, then `over`
    return [...below, z - 0.01, below.at(-1), z, over];
  }
  if (curve(below) && !readsZoom(over) && Math.min(...inputs(below)) >= z) {
    // a curve that starts above the switch is constant below it: its first value
    return ["step", ["zoom"], below[0] === "step" ? below[2] : below[4], z, over];
  }
  if (curve(over) && !readsZoom(below) && Math.min(...inputs(over)) >= z) {
    const first = inputs(over)[0] === z;
    if (over[0] === "step")
      return ["step", ["zoom"], below, ...(first ? [] : [z, over[2]]), ...over.slice(3)];
    return [...over.slice(0, 3), z - 0.01, below, ...(first ? [] : [z, over[4]]), ...over.slice(3)];
  }
  throw new Error(`satellite: can't switch ${what} at zoom ${z}`);
}

/**
 * A layer of the normal map that becomes `over` (its satellite look) where the imagery begins;
 * without a satellite look (area fills, buildings, casings) it ends there.
 */
function untilImagery(
  layer: LayerSpecification,
  over: LayerSpecification | undefined,
): LayerSpecification | undefined {
  // Both looks share the same shields. Avoid serializing their expressions to compare them.
  if (layer === over) return layer;
  if (!over) {
    if ((layer.minzoom ?? 0) >= IMAGERY_FROM) return undefined;
    return { ...layer, maxzoom: Math.min(layer.maxzoom ?? 24, IMAGERY_FROM) };
  }
  const merged = { ...layer } as Record<string, unknown>;
  for (const part of ["paint", "layout"] as const) {
    const a = (layer as unknown as Record<string, Record<string, unknown> | undefined>)[part] ?? {};
    const b = (over as unknown as Record<string, Record<string, unknown> | undefined>)[part] ?? {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[key]) === JSON.stringify(b[key])) out[key] = a[key];
      else if (a[key] === undefined || b[key] === undefined)
        throw new Error(`satellite: ${layer.id} ${key} only in one look`);
      else out[key] = switchAtImagery(a[key], b[key], `${layer.id} ${key}`);
    }
    if (Object.keys(out).length > 0) merged[part] = out;
  }
  return merged as unknown as LayerSpecification;
}

/**
 * Hybrid look over aerial imagery: no area fills or building outlines, roads as light
 * translucent lines, labels from the dark flavour (light text with a dark halo).
 */
function forSatellite(layer: LayerSpecification): LayerSpecification | undefined {
  const id = layer.id;
  if (id === "buildings" || id.startsWith("roads_tunnels")) return undefined;
  if (layer.type === "symbol") {
    // shields as they are: a dark halo smudges their dark text on yellow and white; the
    // one-way arrows are icons without text
    if (id.startsWith("roads_shields") || id === "roads_oneway") return layer;
    // labels: white on a dark halo; POIs keep their colours
    const own = POI_LAYERS.includes(id);
    return {
      ...layer,
      paint: {
        ...layer.paint,
        ...(own ? {} : { "text-color": id.startsWith("water") ? "#cfe8ff" : "#ffffff" }),
        "text-halo-color": "rgba(0, 0, 0, 0.75)",
        "text-halo-width": 1.5,
      },
    };
  }
  if (layer.type !== "line" || !id.startsWith("roads_") || id.startsWith("roads_rail"))
    return layer;
  // the imagery shows runways and piers itself
  if (id.includes("casing") || ["roads_runway", "roads_taxiway", "roads_pier"].includes(id))
    return undefined;
  // paths, ferries and pedestrian streets keep their own colours: they aren't roads for cars
  if (id.startsWith("roads_path_") || id === "roads_ferry" || id === "roads_pedestrian")
    return layer;
  const color = id.includes("highway")
    ? "rgba(255, 214, 120, 0.75)"
    : id.includes("major")
      ? "rgba(255, 240, 210, 0.6)"
      : "rgba(255, 255, 255, 0.4)";
  // bridges: pedestrian streets keep their colour there too (["case", streetlike, colour, …])
  const own = layer.paint?.["line-color"];
  if (id === "roads_bridges" && Array.isArray(own) && own[0] === "case")
    return {
      ...layer,
      paint: {
        ...layer.paint,
        "line-color": [...own.slice(0, 3), color] as ExpressionSpecification,
      },
    };
  return { ...layer, paint: { ...layer.paint, "line-color": color } };
}

/**
 * MapLibre's style diff ignores a missing `minzoom` (and `maxzoom`, stated for every layer
 * below), so going back from the lite style would keep its zoom limits (and from satellite
 * the end of the area fills): the normal style has to state them.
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

/** Our own tiles' credit: OSM's, and Overture's for its places (place/overture.ts). */
export const OVERLAY_ATTRIBUTION =
  '© <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>, <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener">Overture Maps Foundation</a>';

/** Where the map reads an archive by now, if not at its plain address (`replace` in
 * offline/savedMap.ts). Also for a source that comes later: MapLibre's workers still have what they
 * cut from the old tiles, by address. */
export const replaced = new Map<string, string>();

export function buildStyle(options: StyleOptions, shading = true): StyleSpecification {
  const { dark, base, terrain, tilted, contoursUrl, lite, hiking, cycling, indoor, transit } =
    options;
  const satellite = base === "satellite";
  const terrain3d = tilted && terrain;
  const detailed3d = shading && tilted && !lite && !satellite;
  const origin = options.origin ?? window.location.origin;
  // over imagery the dark flavour's labels (light text, dark halo) read best; satellite
  // takes them from the imagery's zoom on, below it is the normal map (untilImagery)
  const flavorDark = dark || satellite;
  const sources: Record<string, SourceSpecification> = {
    [BASEMAP_SOURCE]: {
      type: "vector",
      url: `pmtiles://${origin}${BASEMAP_PATH}`,
      attribution:
        '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    },
  };
  const lang = options.lang ?? language;
  const shields = shieldTileLayers(SHIELD_TILES_SOURCE, detailed3d);
  let baseLayers = basemapLayers({
    driving3d: !!options.driving3d,
    detailed3d,
    drapedTransport: detailed3d && terrain,
    source: BASEMAP_SOURCE,
    palette: dark ? DARK : WARM_LIGHT,
    dark,
    lang,
    shields,
    extraPoiSource: OVERLAY_SOURCE,
  });
  const ground: LayerSpecification[] = [];
  // Follow the road using just the vector tiles. Don't compete with guidance
  // and live traffic for bandwidth every time the vehicle passes another tile.
  const groundPhotos = detailed3d && !options.driving3d && !savesData() && !slowConnection();
  if (satellite || groundPhotos) {
    sources[IMAGERY_SOURCE] = imagerySource(origin, satellite, options.imageryYear);
  }
  if (groundPhotos) {
    // Keep the vector surface underneath, including where a publisher has no
    // coverage. Roads, water, shadows and every label still draw above it.
    baseLayers = insertAfter(baseLayers, "landuse_parking", [groundLayer(dark)]);
  }
  if (satellite) {
    ground.push(imageryLayer());
    const looks = basemapLayers({
      driving3d: !!options.driving3d,
      source: BASEMAP_SOURCE,
      palette: DARK,
      dark: true,
      lang,
      shields,
      extraPoiSource: OVERLAY_SOURCE,
    });
    const over = new Map(looks.flatMap((l) => forSatellite(l) ?? []).map((l) => [l.id, l]));
    // the ground under the imagery ends where it begins: drawn over, it only costs time
    const lastGround = baseLayers.findIndex((l) => l.id === LAST_GROUND_LAYER);
    baseLayers = baseLayers.flatMap(
      (l, i) =>
        untilImagery(l, i <= lastGround && l.type !== "background" ? undefined : over.get(l.id)) ??
        [],
    );
  }
  baseLayers = baseLayers
    .map(lite ? lighten : explicitZoomRange)
    .map((l) => ({ ...l, maxzoom: l.maxzoom ?? 24 }))
    // the lite map's later land use can start where satellite's ends
    .filter((l) => (l.minzoom ?? 0) < (l.maxzoom ?? 24));
  if (options.globe) {
    sources[WORLD_SOURCE] = worldSource(origin, sources);
    baseLayers = withWorld(baseLayers);
  }
  // Beyond the region there are no basemap tiles: land, water and borders from the world
  // overview (zoom 0–5, drawn larger further in) underneath, so the edge of the data isn't a
  // grey void. Inside the region the regional layers cover it.
  if (!lite) {
    sources[WORLD_SOURCE] ??= worldSource(origin, sources);
    // the globe draws the world itself below WORLD_MAX_ZOOM (withWorld)
    baseLayers = withBackdrop(baseLayers, options.globe ? WORLD_MAX_ZOOM : 0);
  }
  const dem = (): SourceSpecification => ({
    type: "raster-dem",
    url: `pmtiles://${origin}/tiles/terrain.pmtiles`,
    encoding: "terrarium",
    tileSize: 512,
    attribution: terrainAttribution(),
  });
  if (terrain) sources[DEM_SOURCE] = dem();
  if (terrain3d) sources[TERRAIN_SOURCE] = dem();
  if (terrain && detailed3d)
    baseLayers = insertAfter(baseLayers, "landuse_parking", [relief(dark)]);
  if (terrain) ground.push(hillshade(flavorDark, satellite, detailed3d));
  if (contoursUrl) {
    sources[CONTOUR_SOURCE] = {
      type: "vector",
      tiles: [contoursUrl],
      maxzoom: 15,
      attribution: terrainAttribution(),
    };
    ground.push(...contourLayers(flavorDark, satellite));
  }
  // over the roads, under the labels
  const overlays: LayerSpecification[] = [];
  const aboveLabels: LayerSpecification[] = [];
  if (transit) {
    sources[TRANSIT_SOURCE] = {
      type: "vector",
      url: `pmtiles://${origin}/tiles/transit.pmtiles`,
      attribution:
        '© <a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    };
    const { below, above } = transitLayers(flavorDark);
    // first: its dimming lies under the other overlays too
    overlays.push(...below);
    aboveLabels.push(...above);
    baseLayers = baseLayers.map(transitPois);
  }
  if (options.driving3d) {
    baseLayers = baseLayers.map((l) => {
      if (l.type !== "symbol") return l;
      // Keep the tiles available to querySourceFeatures for spoken landmarks.
      if (POI_LAYERS.includes(l.id)) return { ...l, filter: ["any"] };
      return l.id === "address_label" ||
        l.id.startsWith("roads_shields") ||
        l.id.startsWith("roads_labels") ||
        l.id === "roads_oneway"
        ? { ...l, layout: { ...l.layout, visibility: "none" } }
        : l;
    });
  }
  // always: the extra POIs come from there too (basemap/pois.ts EXTRA_POI_LAYER), with the
  // places from Overture Maps OSM lacks (ADR 0020)
  sources[OVERLAY_SOURCE] = {
    type: "vector",
    url: `pmtiles://${origin}/tiles/overlays.pmtiles`,
    attribution: OVERLAY_ATTRIBUTION,
  };
  if (indoor) overlays.push(...indoorLayers(flavorDark));
  if (hiking) overlays.push(...routeLayers("hiking", flavorDark));
  if (cycling) overlays.push(...routeLayers("cycling", flavorDark));
  if (hiking) overlays.push(junctionLayer("hiking"));
  if (cycling) overlays.push(junctionLayer("cycling"));
  sources[SHIELD_TILES_SOURCE] = {
    type: "vector",
    url: `pmtiles://${origin}/tiles/shields.pmtiles`,
  };
  const style: StyleSpecification = {
    version: 8,
    light: { anchor: "map", position: [1.5, detailed3d ? SUN_AZIMUTH : 235, 38], intensity: 0.36 },
    glyphs: `${origin}/map-assets/fonts/{fontstack}/{range}.pbf`,
    // our own sprite (POI icons, shields), built by scripts/build-sprites.ts into public/
    sprite: `${origin}/map-sprites/${SPRITE_VERSION}/${dark ? "dark" : "light"}`,
    sources,
    // Keep buildings above roads, under overlays and labels. They halve the frame rate
    // on software renderers, so the lite map skips them.
    layers: beforeLabels(
      insertAfter(baseLayers, LAST_GROUND_LAYER, ground),
      lite
        ? overlays
        : [
            ...(detailed3d ? modelLayers(options, groundPhotos) : [buildings3d(options, false)]),
            ...overlays,
          ],
    ).concat(aboveLabels),
  };
  if (detailed3d) style.state = { owmTerrain: { default: terrain } };
  if (terrain && detailed3d)
    style.sky = {
      "sky-color": dark ? "#0a1a33" : "#81b5e8",
      "horizon-color": dark ? "#34465e" : "#deedfa",
      "fog-color": dark ? "#19385a" : "#9cc1e6",
      "sky-horizon-blend": 0.9,
      "fog-ground-blend": 0.04,
      "horizon-fog-blend": 0.8,
    };
  if (terrain3d) style.terrain = { source: TERRAIN_SOURCE, exaggeration: 1.3 };
  for (const source of Object.values(sources)) {
    const url = "url" in source && replaced.get(source.url?.slice("pmtiles://".length) ?? "");
    if (url) Object.assign(source, { url: `pmtiles://${url}` });
  }
  return style;
}

function worldSource(origin: string, sources: StyleSpecification["sources"]): SourceSpecification {
  return {
    type: "vector",
    url: `pmtiles://${origin}/tiles/world-low.pmtiles`,
    attribution: (sources[BASEMAP_SOURCE] as { attribution?: string }).attribution ?? "",
  };
}

/**
 * The basemap layers drawn from the world overview (zoom 0–8: towns, main roads, rivers)
 * beneath the regional ones (see buildStyle). Areas and water everywhere (the regional
 * layers cover them); lines and labels only outside the region, or they'd be drawn twice.
 */
const BACKDROP_FILLS = new Set(["earth", "landcover", "landuse_park", "water"]);
const BACKDROP_OUTSIDE = new Set([
  "water_river",
  "roads_major_casing",
  "roads_major",
  "roads_highway_casing",
  "roads_highway",
  "roads_rail",
  "boundaries_country",
  "boundaries",
  "water_label_lakes",
  "places_locality",
  "places_region",
  "places_country",
]);

/** The region the basemap extract covers, for `within` (see scripts/data/regions.sh). */
export function regionPolygon() {
  return {
    type: "MultiPolygon",
    coordinates: regionBoxes(servedRegion()).map(([w, s, e, n]) => [
      [
        [w, s],
        [e, s],
        [e, n],
        [w, n],
        [w, s],
      ],
    ]),
  } as const;
}

/**
 * Whether the backdrop is drawn: only while the view reaches beyond the region. Inside it the
 * regional layers cover everything, and hidden layers make MapLibre skip the world tiles
 * (1.6 MB in a zoom-13 view of Köln). MapView keeps it up to date (`syncBackdrop`).
 */
let backdropShown = false;

/** Shows or hides the backdrop for the current view; true if anything changed. */
export function syncBackdrop(map: MapLibreMap): boolean {
  const b = map.getBounds();
  const show = !regionBoxes(servedRegion()).some(
    ([w, s, e, n]) =>
      b.getWest() >= w && b.getEast() <= e && b.getSouth() >= s && b.getNorth() <= n,
  );
  if (show === backdropShown) return false;
  backdropShown = show;
  for (const layer of map.getStyle()?.layers ?? [])
    if (layer.id.startsWith("backdrop-"))
      map.setLayoutProperty(layer.id, "visibility", show ? "visible" : "none");
  return true;
}

function withBackdrop(list: LayerSpecification[], fromZoom = 0): LayerSpecification[] {
  const regional = (l: LayerSpecification) => "source" in l && l.source === BASEMAP_SOURCE;
  const outside = ["!", ["within", regionPolygon()]] as unknown as FilterSpecification;
  const copy = (l: LayerSpecification, outsideOnly: boolean): LayerSpecification => {
    const filter = (l as { filter?: FilterSpecification }).filter;
    return {
      ...l,
      id: `backdrop-${l.id}`,
      source: WORLD_SOURCE,
      layout: {
        ...(l as { layout?: Record<string, unknown> }).layout,
        visibility: backdropShown ? "visible" : "none",
      },
      minzoom: Math.max(l.minzoom ?? 0, fromZoom),
      maxzoom: 24,
      ...(outsideOnly
        ? { filter: filter ? (["all", filter, outside] as FilterSpecification) : outside }
        : {}),
    } as LayerSpecification;
  };
  // fills right above the background, lines and labels right below their regional originals
  const fills = list
    .filter((l) => regional(l) && BACKDROP_FILLS.has(l.id))
    .map((l) => {
      // where the globe's own copy ends (satellite: where the imagery begins), not later
      const world = list.find((w) => w.id === `world-${l.id}`);
      return { ...copy(l, false), ...(world ? { minzoom: world.maxzoom ?? fromZoom } : {}) };
    });
  const at = list.findIndex((l) => l.type === "background") + 1;
  const out: LayerSpecification[] = [];
  for (const [i, l] of list.entries()) {
    if (i === at) out.push(...fills);
    if (regional(l) && BACKDROP_OUTSIDE.has(l.id)) out.push(copy(l, true));
    if (l.id === shieldTileLayerId("alone") && "source" in l && l.source === SHIELD_TILES_SOURCE) {
      // Outside the region only the world's roads exist. Draw their neutral shields right
      // below the regional ones.
      const [world] = shieldLayers(WORLD_SOURCE, NEUTRAL);
      if (world?.type === "symbol" && Array.isArray(world.filter))
        out.push({
          ...copy(world, false),
          filter: [...world.filter, outside],
        } as LayerSpecification);
    }
    out.push(l);
  }
  if (at >= list.length) out.push(...fills);
  return out;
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

function beforeLabels(list: LayerSpecification[], extra: LayerSpecification[]) {
  if (!extra.length) return list;
  const labels = list.findIndex((l) => l.id === LABELS_START_LAYER);
  const out = [...list];
  out.splice(labels >= 0 ? labels : out.length, 0, ...extra);
  return out;
}

/**
 * When the style is rebuilt (light/dark, map/satellite, terrain), keep our own overlay
 * sources and layers (traffic, routes, …). Overlay layers carry
 * `metadata["owm:below-labels"]` if they belong under the labels and
 * `metadata["owm:ground"]` to draw on the terrain with the roads.
 */
export function carryOverOverlays(
  previous: StyleSpecification | undefined,
  next: StyleSpecification,
  driving3d = false,
): StyleSpecification {
  if (!previous) return next;
  const sources = { ...next.sources };
  for (const [id, source] of Object.entries(previous.sources)) {
    if (!STYLE_SOURCES.has(id)) sources[id] = source;
  }
  const overlays = previous.layers.filter(
    (l) => "source" in l && typeof l.source === "string" && !STYLE_SOURCES.has(l.source),
  );
  // Every run of ground layers separated by a label or building costs another
  // pass of the terrain mesh. Keep traffic on the ground with the roads.
  const canopy = next.layers.findIndex((l) => l.id === CANOPY_LAYER);
  const ground: LayerSpecification[] = [];
  const below: LayerSpecification[] = [];
  const above: LayerSpecification[] = [];
  for (const layer of overlays) {
    const meta = layer.metadata as Record<string, unknown> | undefined;
    if (canopy >= 0 && next.terrain && meta?.["owm:ground"] === true) ground.push(layer);
    else if (meta?.["owm:below-labels"] === true) below.push(layer);
    else above.push(layer);
  }
  // Keep the route above opaque buildings, trees and railways, even at a
  // blind turn. Only the translucent driving fallback can sit on top.
  const labelIndex = next.layers.findIndex(
    (l) => l.id === LABELS_START_LAYER || (driving3d && canopy < 0 && l.id === BUILDINGS_3D_LAYER),
  );
  // MapLibre keeps a layer's old minimum if the style diff omits it. Switching off
  // the globe must reset the regional layers that withWorld raised to zoom 6.
  const previousLayers = new Map(previous.layers.map((l) => [l.id, l]));
  const base = next.layers.map((l) =>
    l.minzoom === undefined && previousLayers.get(l.id)?.minzoom !== undefined
      ? { ...l, minzoom: 0 }
      : l,
  );
  if (labelIndex >= 0) base.splice(labelIndex, 0, ...below);
  else base.push(...below);
  if (ground.length) base.splice(canopy, 0, ...ground);
  return {
    // The globe setting is applied on the live map. Avoid laying out the tiles twice.
    ...(previous.projection ? { projection: previous.projection } : {}),
    ...next,
    sources,
    layers: [...base, ...above],
  };
}
