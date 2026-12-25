import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { LegendLayer } from "../map/legend.ts";
import { NETWORK_WIDTHS } from "../map/style.ts";

/**
 * How cycle tracks and lanes are drawn (docs/data-sources/cycleways.md), on the web and, exported
 * by scripts/export-native-style.ts, in the Android app. All in one colour; what it is, the
 * line says: solid is apart from the cars, dashed a painted lane, dotted shared with others.
 */
export const CYCLEWAYS = { source: "owm-cycleways", tiles: "/tiles/cycleways.pmtiles" };
export const CYCLEWAYS_FROM = 11;

const COLORS = {
  light: { bike: "#0b7a75", none: "#6b7280", casing: "#ffffff" },
  dark: { bike: "#4fd8cf", none: "#9ca3af", casing: "#14171c" },
};
/** In line widths. Dots have round ends. */
const DASH = { lane: [2.4, 1.2], dots: [0.1, 1.9] };

type Stops = [zoom: number, value: number][];
/**
 * A width in px by zoom. `route`: how much more of it where a signed route runs, for each px its
 * line is wide (map/style.ts), so that ours shows on both sides of it.
 */
const byZoom = (stops: Stops, route = 0): ExpressionSpecification =>
  [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([zoom, value]) => [
      zoom,
      route ? ["+", value, ["*", routeWidth(zoom) * route, ROUTE]] : value,
    ]),
  ] as never;
/** The signed route's line in NETWORK_WIDTHS, 0 without one. */
const ROUTE = [
  "match",
  ["get", "route"],
  3,
  NETWORK_WIDTHS.long,
  2,
  NETWORK_WIDTHS.regional,
  1,
  NETWORK_WIDTHS.local,
  0,
];
/** What those are multiplied with at a zoom (`routeLayers`). */
const routeWidth = (zoom: number) => (zoom <= 12 ? 1.5 : Math.min(2.5, 1.5 + (zoom - 12) / 4));
const by = (factor: number, stops: Stops, plus = 0): Stops =>
  stops.map(([zoom, value]) => [zoom, value * factor + plus]);
const is = (...kinds: string[]): ExpressionSpecification => [
  "in",
  ["get", "kind"],
  ["literal", kinds],
];

/** A way of its own, and what is at a road's side. */
const WAY: Stops = [
  [11, 0.9],
  [13, 2],
  [15, 3.2],
  [18, 7],
];
const SIDE: Stops = [
  [12, 1],
  [14, 1.8],
  [16, 2.8],
  [18, 4.5],
];
/** How far from the road's middle its sides are: at the edge of a main road. */
const EDGE: Stops = [
  [12, 1.6],
  [14, 3],
  [16, 7],
  [18, 20],
];

const layer = (id: string, rest: object, sourceLayer = "cycleways") =>
  ({
    id: `owm-cycleways-${id}`,
    type: "line",
    source: CYCLEWAYS.source,
    "source-layer": sourceLayer,
    metadata: { "owm:below-labels": true },
    ...rest,
  }) as LayerSpecification;

export function cyclewayLayers(dark: boolean): LayerSpecification[] {
  const c = COLORS[dark ? "dark" : "light"];
  const round = { "line-join": "round", "line-cap": "round" };
  const along: ExpressionSpecification = ["!", ["has", "both"]];
  /** At a road's sides: both of them are one line of the tiles, one of them is a line of its own. */
  const sides = (id: string, kinds: string[], dash?: number[]) => {
    const rest = { minzoom: 12, layout: dash === DASH.dots ? round : { "line-join": "round" } };
    const paint = { "line-color": c.bike, ...(dash ? { "line-dasharray": dash } : {}) };
    return [
      layer(`${id}-both`, {
        ...rest,
        filter: ["all", is(...kinds), ["has", "both"]],
        paint: {
          ...paint,
          "line-width": byZoom(SIDE),
          "line-gap-width": byZoom(
            EDGE.map(([zoom, edge], i) => [zoom, 2 * edge - (SIDE[i]?.[1] ?? 0)]),
          ),
        },
      }),
      layer(
        `${id}-side`,
        {
          ...rest,
          filter: is(...kinds),
          paint: { ...paint, "line-width": byZoom(SIDE), "line-offset": byZoom(EDGE) },
        },
        "sides",
      ),
    ];
  };
  const way = (id: string, kind: string, dash?: number[]) =>
    layer(id, {
      filter: ["all", is(kind), along],
      layout: round,
      paint: {
        "line-color": c.bike,
        "line-width": byZoom(WAY, 1),
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    });
  return [
    layer("street", {
      filter: is("street"),
      layout: round,
      paint: { "line-color": c.bike, "line-width": byZoom(by(2.4, WAY), 1), "line-opacity": 0.35 },
    }),
    layer("casing", {
      minzoom: 12,
      filter: ["all", is("track", "shared"), along],
      layout: round,
      paint: { "line-color": c.casing, "line-width": byZoom(by(1, WAY, 2), 1) },
    }),
    way("track", "track"),
    way("shared", "shared", DASH.dots),
    ...sides("beside", ["track"]),
    ...sides("lane", ["lane"], DASH.lane),
    ...sides("soft", ["shared", "advisory", "bus"], DASH.dots),
    // what a tap finds: the lines themselves are too thin for a finger
    // (with something on both sides of the road, from one to the other)
    layer("hit", {
      minzoom: 12,
      paint: {
        "line-opacity": 0,
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          ...EDGE.flatMap(([zoom, edge]) => [zoom, ["case", ["has", "both"], 2 * edge + 12, 14]]),
        ],
      },
    }),
    layer(
      "sides-hit",
      { minzoom: 12, paint: { "line-opacity": 0, "line-width": 12, "line-offset": byZoom(EDGE) } },
      "sides",
    ),
    layer("none", {
      type: "symbol",
      minzoom: 13,
      filter: is("none"),
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 70,
        "text-field": "×",
        "text-font": ["Noto Sans Medium"],
        "text-size": 15,
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "text-keep-upright": false,
      },
      paint: { "text-color": c.none, "text-halo-color": c.casing, "text-halo-width": 1 },
    }),
  ];
}

/** Cycle tracks and lanes in the legend of the cycle routes. */
export const CYCLEWAY_LEGEND: LegendLayer = {
  source: CYCLEWAYS.source,
  layers: ["track", "shared", "street", "beside-both", "beside-side", "lane-both", "lane-side"]
    .concat("soft-both", "soft-side", "none")
    .map((id) => `owm-cycleways-${id}`),
  from: CYCLEWAYS_FROM,
  key: (look) => {
    const c = COLORS[look === "light" ? "light" : "dark"];
    const line = [c.bike];
    return [
      { label: "cycleTrack", from: 11, swatch: { line, width: 2.7 } },
      { label: "cycleLane", from: 12, swatch: { line, width: 2, dash: DASH.lane } },
      { label: "cycleShared", from: 11, swatch: { line, width: 2.7, dash: DASH.dots } },
      { label: "cycleStreet", from: 11, swatch: { line, width: 7, opacity: 0.35 } },
      { label: "cycleNone", from: 13, swatch: { mark: "×", color: c.none } },
    ];
  },
};
