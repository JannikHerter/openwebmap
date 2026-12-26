import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from "maplibre-gl";
import { DARK, WARM_LIGHT } from "./basemap/palette.ts";
import { POI_LAYERS } from "./basemap/pois.ts";

/**
 * The "Public transport" map layer: train, S-Bahn, U-Bahn, tram and bus lines from OSM route
 * relations, bundled per stretch of track (scripts/data/build-transit-lines.sh,
 * docs/data-sources/map-layers.md#public-transport).
 *
 * The map underneath is dimmed so the lines stand out (as in the transit views of other maps):
 * regional and long-distance trains are one grey line with their refs, S-Bahn, U-Bahn,
 * Stadtbahn and trams each a line in their own colour side by side (`o`: the offset from the
 * bundle's middle in line widths) with a badge, buses thinner lines from zoom 12.
 */
export const TRANSIT_SOURCE = "owm-pt";
/** The badge behind a line's ref, tinted per line (an SDF image made by MapView). */
export const TRANSIT_BADGE = "owm-pt-badge";
/** Layers a click on the map lands on (for the popup and to skip the POI lookup). */
export const TRANSIT_CLICK_LAYERS = ["owm-pt-urban", "owm-pt-rail", "owm-pt-bus"];

/** "S11" and "S11: Düsseldorf – Bergisch Gladbach" → the name; "4" and "Lijn 4" → both. */
export function lineName(ref = "", name = ""): string | undefined {
  if (!name || name === ref) return ref || undefined;
  return !ref || name.startsWith(ref) ? name : `${ref} ${name}`;
}

/** `sample`: three lines' colours, for the legend (each line has its own on the map). */
export const TRANSIT_COLORS = {
  light: {
    casing: "#ffffff",
    rail: "#4b5563",
    bus: "#7c3aed",
    ferry: "#0369a1",
    stop: "#ffffff",
    stopRing: "#1f2937",
    sample: ["#e2001a", "#008d4f", "#0063b0"],
  },
  dark: {
    casing: "#15171b",
    rail: "#a3a9b4",
    bus: "#a78bfa",
    ferry: "#7dd3fc",
    stop: "#e5e7eb",
    stopRing: "#111418",
    sample: ["#e2001a", "#008d4f", "#0063b0"],
  },
};

/** Width of one urban line, by zoom; a bundle is as wide as its lines together. */
const URBAN_WIDTH: Array<[number, number]> = [
  [9, 1.6],
  [12, 2.6],
  [15, 4],
  [18, 6.5],
];

function byZoom(stops: Array<[number, number]>, scale?: ExpressionSpecification) {
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([z, v]) => [z, scale ? ["*", scale, v] : v]),
  ] as ExpressionSpecification;
}

const group = (g: string): ExpressionSpecification => ["==", ["get", "g"], g];

/**
 * Lines and stops go under the basemap's labels; the badges and station names over them, so
 * they win the collisions with POIs and street names (the layer higher up is placed first).
 */
export function transitLayers(dark: boolean): {
  below: LayerSpecification[];
  above: LayerSpecification[];
} {
  const all = layers(dark);
  const top = new Set(["owm-pt-urban-labels", "owm-pt-stop-labels"]);
  return {
    below: all.filter((l) => !top.has(l.id)),
    above: all.filter((l) => top.has(l.id)),
  };
}

/** POIs that belong to public transport; the others wait until zoom 17 on the transit map. */
export const TRANSIT_POIS = [
  "station",
  "halt",
  "bus_station",
  "ferry_terminal",
  "tram_stop",
  "bus_stop",
  "aerodrome",
];

/** The POI layers on the transit map: stations and stops, the rest from zoom 17. */
export function transitPois(layer: LayerSpecification): LayerSpecification {
  if (!POI_LAYERS.includes(layer.id) || layer.type !== "symbol") return layer;
  const filter = [
    "all",
    layer.filter ?? true,
    ["any", ["in", ["get", "kind"], ["literal", TRANSIT_POIS]], [">=", ["zoom"], 17]],
  ] as FilterSpecification;
  return { ...layer, filter };
}

function layers(dark: boolean): LayerSpecification[] {
  const ground = (dark ? DARK : WARM_LIGHT).earth;
  const { casing, rail, bus, ferry, stop, stopRing } = TRANSIT_COLORS[dark ? "dark" : "light"];
  const halo = dark ? "#111418" : "#ffffff";
  const text = dark ? "#e5e7eb" : "#374151";
  const colour: ExpressionSpecification = dark ? ["get", "cd"] : ["get", "c"];
  const offset = ["get", "o"] as ExpressionSpecification;
  return [
    // the map below, lighter (darker on the dark map), so the lines stand out; labels stay
    {
      id: "owm-pt-dim",
      type: "background",
      paint: { "background-color": ground, "background-opacity": dark ? 0.35 : 0.5 },
    },
    {
      id: "owm-pt-bus",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("bus"),
      minzoom: 12,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": bus,
        "line-opacity": 0.55,
        // corridors with many lines wider
        "line-width": byZoom(
          [
            [12, 0.8],
            [15, 1.6],
            [18, 3],
          ],
          ["min", 2, ["+", 0.7, ["*", 0.15, ["get", "n"]]]],
        ),
      },
    },
    {
      id: "owm-pt-ferry",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("ferry"),
      paint: {
        "line-color": ferry,
        "line-width": byZoom([
          [8, 1],
          [14, 2],
        ]),
        "line-dasharray": [3, 2],
      },
    },
    {
      id: "owm-pt-rail-casing",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("rail"),
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": casing,
        "line-width": byZoom(
          [
            [5, 1.6],
            [10, 3.4],
            [14, 5.5],
            [18, 9],
          ],
          ["case", ["==", ["get", "ld"], 1], 1.4, 1],
        ),
      },
    },
    {
      id: "owm-pt-rail",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("rail"),
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": rail,
        // long-distance lines heavier, so they read as the network's trunk zoomed out
        "line-width": byZoom(
          [
            [5, 0.8],
            [10, 1.8],
            [14, 3],
            [18, 5],
          ],
          ["case", ["==", ["get", "ld"], 1], 1.5, 1],
        ),
      },
    },
    // urban lines: all casings first, then all lines, so a bundle has one outline
    {
      id: "owm-pt-urban-casing",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("urban"),
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": casing,
        "line-width": byZoom(URBAN_WIDTH.map(([z, w]) => [z, w + 2])),
        "line-offset": byZoom(URBAN_WIDTH, offset),
      },
    },
    {
      id: "owm-pt-urban",
      type: "line",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: group("urban"),
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": colour,
        "line-width": byZoom(URBAN_WIDTH),
        "line-offset": byZoom(URBAN_WIDTH, offset),
      },
    },
    // stations: white with a dark ring, as on transit maps
    {
      id: "owm-pt-stops",
      type: "circle",
      source: TRANSIT_SOURCE,
      "source-layer": "stops",
      paint: {
        "circle-color": stop,
        "circle-stroke-color": stopRing,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 1, 14, 1.8],
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          9,
          ["match", ["get", "kind"], "station", 2.6, 1.8],
          14,
          ["match", ["get", "kind"], "station", 5, "tram", 3, 4],
          18,
          ["match", ["get", "kind"], "station", 8, "tram", 5, 6],
        ],
      },
    },
    {
      id: "owm-pt-rail-labels",
      type: "symbol",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: ["all", group("rail"), ["has", "refs"]],
      minzoom: 11,
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "refs"],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
        "symbol-spacing": 400,
        "text-max-angle": 30,
      },
      paint: { "text-color": text, "text-halo-color": halo, "text-halo-width": 1.5 },
    },
    {
      id: "owm-pt-bus-labels",
      type: "symbol",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: ["all", group("bus"), ["has", "refs"]],
      minzoom: 15,
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "refs"],
        "text-font": ["Noto Sans Medium"],
        "text-size": 10,
        "symbol-spacing": 350,
        "text-max-angle": 30,
      },
      paint: { "text-color": bus, "text-halo-color": halo, "text-halo-width": 1.5 },
    },
    // a badge in the line's colour, upright, every few hundred pixels along the line
    {
      id: "owm-pt-urban-labels",
      type: "symbol",
      source: TRANSIT_SOURCE,
      "source-layer": "lines",
      filter: ["all", group("urban"), ["!=", ["get", "ref"], ""]],
      minzoom: 12,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 300,
        "text-field": ["get", "ref"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 16, 12],
        "text-rotation-alignment": "viewport",
        "icon-rotation-alignment": "viewport",
        "icon-image": TRANSIT_BADGE,
        "icon-text-fit": "both",
        "icon-text-fit-padding": [1, 4, 1, 4],
        "text-max-width": 6,
      },
      paint: {
        "icon-color": colour,
        "text-color": dark ? ["coalesce", ["get", "tcd"], ["get", "tc"]] : ["get", "tc"],
      },
    },
    // station names before the basemap shows stations itself (zoom 13, tier 1 POIs)
    {
      id: "owm-pt-stop-labels",
      type: "symbol",
      source: TRANSIT_SOURCE,
      "source-layer": "stops",
      filter: ["in", ["get", "kind"], ["literal", ["station", "halt", "metro"]]],
      minzoom: 10,
      maxzoom: 13,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 10, 10, 13, 12],
        "text-variable-anchor": ["right", "left", "top", "bottom"],
        "text-radial-offset": 0.6,
        "text-max-width": 8,
        "symbol-sort-key": ["match", ["get", "kind"], "station", 0, 1],
      },
      paint: { "text-color": text, "text-halo-color": halo, "text-halo-width": 1.5 },
    },
  ];
}

/**
 * The badge image: a rounded box as a signed distance field, so `icon-color` tints it per
 * line. Stretches around the text (`icon-text-fit`) like the junction pills (pill.ts).
 */
export function transitBadge(): {
  width: number;
  height: number;
  data: Uint8Array;
  options: {
    pixelRatio: number;
    sdf: true;
    stretchX: Array<[number, number]>;
    stretchY: Array<[number, number]>;
    content: [number, number, number, number];
  };
} {
  const ratio = 2;
  // MapLibre's SDF icons: 191 (0.75) is the edge, falling by 255 over 8 px per pixel ratio
  const buffer = 8 * ratio;
  const w = 24 * ratio + 2 * buffer;
  const h = 18 * ratio + 2 * buffer;
  const r = 5 * ratio;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // signed distance to the rounded box (negative inside)
      const qx = Math.abs(x + 0.5 - w / 2) - (w / 2 - buffer - r);
      const qy = Math.abs(y + 0.5 - h / 2) - (h / 2 - buffer - r);
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const d = outside + Math.min(Math.max(qx, qy), 0) - r;
      const a = Math.round(191 - (d / buffer) * 191);
      data[(y * w + x) * 4 + 3] = Math.max(0, Math.min(255, a));
    }
  const left = buffer + r;
  return {
    width: w,
    height: h,
    data,
    options: {
      pixelRatio: ratio,
      sdf: true,
      stretchX: [[left, w - left]],
      stretchY: [[h / 2 - 1, h / 2 + 1]],
      content: [left, buffer + ratio, w - left, h - buffer - ratio],
    },
  };
}
