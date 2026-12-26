import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import { POI_COLORS } from "../map/basemap/palette.ts";
import { poiSprite, SHELTER_ICON } from "../map/basemap/pois.ts";
import type { LegendLayer } from "../map/legend.ts";
import { NETWORK_WIDTHS } from "../map/style.ts";
import { HUTS_LAYER } from "../map/themeTap.ts";

/**
 * How hard paths are, and huts, shelters and drinking water (docs/data-sources/trails.md), on the
 * web and, exported by scripts/export-native-style.ts, in the Android app. The lines are those of
 * the Swiss national map: solid, dashed and dotted.
 * Further in each line has its grade written beside it, so no colour has to be told apart.
 */
export const TRAILS = { source: "owm-trails", tiles: "/tiles/trails.pmtiles" };
export const TRAILS_FROM = 12;

const COLORS = {
  light: { easy: "#a16207", mountain: "#be1861", alpine: "#1d4ed8", casing: "#ffffff" },
  dark: { easy: "#facc15", mountain: "#f58ac0", alpine: "#7cb0ff", casing: "#14171c" },
};
/** In line widths. Dots have round ends; a via ferrata is drawn as the rungs of a ladder. */
const DASH = { mountain: [2.6, 1.3], alpine: [0.1, 1.9], ferrata: [0.3, 0.6] };

/** The signed route's line in NETWORK_WIDTHS, 0 without one: ours shows on both sides of it. */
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
const width = (factor: number, plus = 0): ExpressionSpecification =>
  [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...(
      [
        [12, 1, 1.2],
        [14, 2.2, 2.2],
        [16, 3.4, 2.5],
        [18, 5, 2.5],
      ] as const
    ).flatMap(([zoom, own, route]) => [zoom, ["+", own * factor + plus, ["*", route, ROUTE]]]),
  ] as never;

const line = (id: string, rest: object) =>
  ({
    id: `owm-trails-${id}`,
    type: "line",
    source: TRAILS.source,
    "source-layer": "trails",
    minzoom: TRAILS_FROM,
    metadata: { "owm:theme": true },
    ...rest,
  }) as LayerSpecification;

const GRADE = ["coalesce", ["get", "grade"], 0];
const ferrata = ["has", "ferrata"];
const graded = (from: number, to: number) => [
  "all",
  ["!", ferrata],
  [">=", GRADE, from],
  ["<=", GRADE, to],
];

const isHut = ["in", ["get", "kind"], ["literal", ["alpine_hut", "wilderness_hut"]]];

/** `name`: in the user's language, as the basemap has it. */
export function trailLayers(dark: boolean, name: ExpressionSpecification): LayerSpecification[] {
  const c = COLORS[dark ? "dark" : "light"];
  const poi = POI_COLORS[dark ? "dark" : "light"];
  const round = { "line-join": "round", "line-cap": "round" };
  const path = (id: string, color: string, filter: unknown, dash?: number[]) =>
    line(id, {
      filter,
      layout: dash === DASH.mountain ? { "line-join": "round" } : round,
      paint: {
        "line-color": color,
        "line-width": width(1),
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    });
  const points = (id: string, minzoom: number, filter: unknown, rest: object) =>
    ({
      id,
      type: "symbol",
      source: TRAILS.source,
      "source-layer": "places",
      minzoom,
      filter,
      // (among the places of the basemap: map/theme.ts)
      metadata: { "owm:place": true },
      ...rest,
    }) as LayerSpecification;
  const icon = {
    "icon-image": [
      "match",
      ["get", "kind"],
      "alpine_hut",
      poiSprite("lodging", "carto:tourism/alpinehut"),
      "wilderness_hut",
      poiSprite("lodging", "carto:tourism/wilderness_hut"),
      "drinking_water",
      poiSprite("public", "maki:drinking-water"),
      poiSprite(...SHELTER_ICON),
    ],
    "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.85, 17, 1],
    "icon-padding": 1,
  };
  return [
    line("casing", {
      layout: round,
      paint: { "line-color": c.casing, "line-width": width(1, 2), "line-opacity": 0.85 },
    }),
    path("easy", c.easy, graded(1, 1)),
    path("mountain", c.mountain, graded(2, 3), DASH.mountain),
    path("alpine", c.alpine, graded(4, 6), DASH.alpine),
    line("ferrata", {
      filter: ferrata,
      paint: {
        "line-color": c.alpine,
        "line-width": width(2.6),
        "line-dasharray": DASH.ferrata,
      },
    }),
    // what a tap finds: the lines themselves are too thin for a finger
    line("hit", { paint: { "line-opacity": 0, "line-width": 14 } }),
    line("labels", {
      type: "symbol",
      minzoom: 14,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 260,
        "text-field": [
          "case",
          ferrata,
          ["concat", ["coalesce", ["get", "name"], ""], " ", ["coalesce", ["get", "scale"], ""]],
          ["concat", "T", ["to-string", GRADE]],
        ],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
        "text-max-angle": 35,
        "text-offset": [0, 1],
      },
      paint: {
        "text-color": ["step", ["case", ferrata, 6, GRADE], c.easy, 2, c.mountain, 4, c.alpine],
        "text-halo-color": c.casing,
        "text-halo-width": 1.5,
      },
    }),
    points("owm-trails-places", 13, ["!", isHut], {
      layout: { ...icon, "symbol-sort-key": ["match", ["get", "kind"], "shelter", 0, 1] },
    }),
    points(HUTS_LAYER, 10, isHut, {
      layout: {
        ...icon,
        "symbol-sort-key": ["match", ["get", "kind"], "alpine_hut", 0, 1],
        "text-field": ["step", ["zoom"], "", 11, ["coalesce", name, ""]],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
        "text-max-width": 8,
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 1.05,
        "text-justify": "auto",
        "text-optional": true,
      },
      paint: {
        "text-color": poi.lodging,
        "text-halo-color": c.casing,
        "text-halo-width": 1.4,
      },
    }),
  ];
}

/** The difficulty of the paths in the legend of the hiking routes. */
export const TRAIL_LEGEND: LegendLayer = {
  source: TRAILS.source,
  layers: ["easy", "mountain", "alpine", "ferrata", "huts", "places"].map(
    (id) => `owm-trails-${id}`,
  ),
  from: TRAILS_FROM,
  key: (look) => {
    const c = COLORS[look === "light" ? "light" : "dark"];
    const swatch = (color: string, dash?: number[], width = 2.6) => ({
      line: [color],
      width,
      ...(dash ? { dash } : {}),
    });
    const from = TRAILS_FROM;
    return [
      { label: "sacPartT1", from, swatch: swatch(c.easy) },
      { label: "trailMountain", from, swatch: swatch(c.mountain, DASH.mountain) },
      { label: "trailAlpine", from, swatch: swatch(c.alpine, DASH.alpine) },
      { label: "trailFerrata", from, swatch: swatch(c.alpine, DASH.ferrata, 6) },
    ];
  },
};
