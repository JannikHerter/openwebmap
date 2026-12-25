import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { LegendLayer, MapLook } from "../map/legend.ts";

/**
 * How ski pistes and lifts are drawn (docs/data-sources/pistes.md), on the web and, exported by
 * scripts/export-native-style.ts, in the Android app. Difficulty has the colours of the signs and,
 * for who can't tell them apart, one to four dots. What nobody has secured is dotted, never a
 * solid line.
 */
export const PISTE_SOURCE = "owm-pistes";
export const PISTE_TILES = "/tiles/pistes.pmtiles";
export const PISTES_FROM = 9;

/** The sign's colours, easiest first (`level` 1 to 4), and the one for "nobody mapped it". */
const LEVELS = ["#15914a", "#1d6fd8", "#dc2626", "#17181a"] as const;
const UNKNOWN = "#8b919a";
const CASING = "#ffffff";
/** On the light map, and on the dark one and aerial photos. */
const COLORS = {
  light: { sled: "#7c3aed", hike: "#be185d", tour: "#a16207", lift: "#374151", halo: "#ffffff" },
  dark: { sled: "#c4b5fd", hike: "#f9a8d4", tour: "#facc15", lift: "#e5e7eb", halo: "#111418" },
};
const DASH = { sled: [3, 1.5], hike: [1.5, 1.5], tour: [0.1, 2], snowLift: [3, 2] };

const is = (...kinds: string[]): ExpressionSpecification => [
  "in",
  ["get", "kind"],
  ["literal", kinds],
];
/** Cross-country routes that nobody prepares, often marked over open mountains: as ski tours. */
const unprepared: ExpressionSpecification = ["all", is("nordic"), ["has", "ungroomed"]];
const nordic: ExpressionSpecification = ["all", is("nordic"), ["!", ["has", "ungroomed"]]];
const level: ExpressionSpecification = [
  "match",
  ["get", "level"],
  ...LEVELS.flatMap((color, i) => [i + 1, color]),
  UNKNOWN,
] as never;
/** Line widths at zoom 9, 13 and 17. */
const width = (a: number, b: number, c: number): ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["zoom"],
  9,
  a,
  13,
  b,
  17,
  c,
];

/** Whether a lift carries people without skis: not a drag lift, nor one that is closed in summer. */
const carriesWalkers: ExpressionSpecification = ["!", ["any", ["has", "snow"], ["has", "winter"]]];
const name: ExpressionSpecification = [
  "case",
  ["all", ["has", "ref"], ["has", "name"]],
  ["concat", ["get", "ref"], " ", ["get", "name"]],
  ["coalesce", ["get", "ref"], ["get", "name"], ""],
];
const short: ExpressionSpecification = ["coalesce", ["get", "ref"], ["get", "name"], ""];
const dots: ExpressionSpecification = [
  "match",
  ["get", "level"],
  1,
  "•",
  2,
  "••",
  3,
  "•••",
  4,
  "••••",
  "",
];

/** With the dots, for pistes only: the difficulty of a tour is measured otherwise. */
const pisteLabel = (text: ExpressionSpecification): ExpressionSpecification => [
  "case",
  is("downhill", "nordic", "connection"),
  ["concat", text, ["case", ["any", ["has", "name"], ["has", "ref"]], " ", ""], dots],
  text,
];

const layer = (
  id: string,
  type: "line" | "fill" | "symbol",
  sourceLayer: "pistes" | "areas" | "lifts",
  rest: object,
) =>
  ({
    id,
    type,
    source: PISTE_SOURCE,
    "source-layer": sourceLayer,
    metadata: { "owm:below-labels": true },
    ...rest,
  }) as LayerSpecification;

const labels = (id: string, sourceLayer: "pistes" | "lifts", rest: object, halo: string) => {
  const { layout, paint, ...others } = rest as { layout: object; paint: object };
  return layer(id, "symbol", sourceLayer, {
    ...others,
    layout: {
      "symbol-placement": "line",
      "text-font": ["Noto Sans Medium"],
      "text-size": 11,
      "symbol-spacing": 300,
      "text-max-angle": 35,
      ...layout,
    },
    paint: { "text-halo-color": halo, "text-halo-width": 1.5, ...paint },
  });
};

/** Pistes, and the lifts that are of use to skiers only. */
export function pisteLayers(dark: boolean): LayerSpecification[] {
  const c = COLORS[dark ? "dark" : "light"];
  const slope = is("downhill", "connection", "park", "play");
  const round = { "line-join": "round", "line-cap": "round" };
  const trail = (kind: "sled" | "hike", dash: number[]) =>
    layer(`owm-pistes-${kind}`, "line", "pistes", {
      filter: is(kind),
      layout: { "line-join": "round" },
      paint: { "line-color": c[kind], "line-width": width(1, 2, 4), "line-dasharray": dash },
    });
  return [
    layer("owm-pistes-areas", "fill", "areas", {
      minzoom: 12,
      // (an ungroomed or off-piste slope is no piste to fill)
      filter: ["!", ["any", is("offpiste", "skitour"), unprepared]],
      paint: { "fill-color": level, "fill-opacity": 0.22 },
    }),
    layer("owm-pistes-casing", "line", "pistes", {
      filter: slope,
      layout: round,
      paint: { "line-color": CASING, "line-width": width(2, 5, 9), "line-opacity": 0.9 },
    }),
    layer("owm-pistes-downhill", "line", "pistes", {
      filter: slope,
      layout: round,
      paint: { "line-color": level, "line-width": width(1.2, 3, 6) },
    }),
    // two tracks, on white: black ones have to show on the dark map too
    layer("owm-pistes-nordic-casing", "line", "pistes", {
      filter: nordic,
      layout: { "line-join": "round" },
      paint: { "line-color": CASING, "line-width": width(2, 5.5, 9), "line-opacity": 0.9 },
    }),
    layer("owm-pistes-nordic", "line", "pistes", {
      filter: nordic,
      layout: { "line-join": "round" },
      paint: {
        "line-color": level,
        "line-width": width(0.5, 1.4, 2.4),
        "line-gap-width": width(0.5, 1.4, 2.4),
      },
    }),
    trail("sled", DASH.sled),
    trail("hike", DASH.hike),
    layer("owm-pistes-tour", "line", "pistes", {
      filter: ["any", is("offpiste", "skitour"), unprepared],
      layout: round,
      paint: {
        "line-color": c.tour,
        "line-width": width(1.4, 2.4, 4),
        "line-dasharray": DASH.tour,
      },
    }),
    labels(
      "owm-pistes-labels",
      "pistes",
      {
        minzoom: 13,
        layout: {
          // a slope is short on the map, and its sign has the number: the name when there is room
          "text-field": ["step", ["zoom"], pisteLabel(short), 15, pisteLabel(name)],
          "symbol-spacing": 200,
        },
        paint: {
          "text-color": [
            "match",
            ["get", "kind"],
            "sled",
            c.sled,
            "hike",
            c.hike,
            ["offpiste", "skitour"],
            c.tour,
            // (black and blue are hard to read on the dark map)
            dark ? "#f3f4f6" : level,
          ],
        },
      },
      c.halo,
    ),
    layer("owm-pistes-drag-lifts", "line", "lifts", {
      filter: ["!", carriesWalkers],
      paint: {
        "line-color": c.lift,
        "line-width": width(0.8, 1.4, 2.4),
        "line-dasharray": DASH.snowLift,
      },
    }),
    labels(
      "owm-pistes-drag-lifts-labels",
      "lifts",
      {
        minzoom: 14,
        filter: ["!", carriesWalkers],
        layout: { "text-field": name },
        paint: { "text-color": c.lift },
      },
      c.halo,
    ),
  ];
}

/** The lifts that also carry people on foot: on the hiking map too. */
export function liftLayers(dark: boolean): LayerSpecification[] {
  const c = COLORS[dark ? "dark" : "light"];
  return [
    layer("owm-lifts", "line", "lifts", {
      filter: carriesWalkers,
      paint: { "line-color": c.lift, "line-width": width(1, 1.8, 3) },
    }),
    // the cross ticks of a lift on paper maps: very short dashes of a wide line
    layer("owm-lifts-ticks", "line", "lifts", {
      minzoom: 11,
      filter: carriesWalkers,
      paint: { "line-color": c.lift, "line-width": width(5, 8, 12), "line-dasharray": [0.2, 1.8] },
    }),
    labels(
      "owm-lifts-labels",
      "lifts",
      {
        minzoom: 13,
        filter: carriesWalkers,
        layout: { "text-field": name, "text-offset": [0, 1] },
        paint: { "text-color": c.lift },
      },
      c.halo,
    ),
  ];
}

const lift = (look: MapLook) => ({
  label: "legendLift" as const,
  from: PISTES_FROM,
  swatch: { line: [COLORS[look === "light" ? "light" : "dark"].lift], width: 1.8, ticks: true },
});

/** The lifts on the hiking map: a line more in its legend, where there are any. */
export const LIFT_LEGEND: LegendLayer = {
  source: PISTE_SOURCE,
  layers: ["owm-lifts"],
  from: PISTES_FROM,
  key: (look) => [lift(look)],
};

export const PISTE_LEGEND: LegendLayer = {
  source: PISTE_SOURCE,
  layers: [
    "owm-pistes-downhill",
    "owm-pistes-nordic",
    "owm-pistes-sled",
    "owm-pistes-hike",
    "owm-pistes-tour",
    "owm-pistes-drag-lifts",
    "owm-lifts",
  ],
  from: PISTES_FROM,
  key: (look) => {
    const c = COLORS[look === "light" ? "light" : "dark"];
    const slope = (color: string) => ({ line: [color], width: 3, casing: CASING });
    const names = ["pisteNovice", "pisteEasy", "pisteIntermediate", "pisteAdvanced"] as const;
    const trail = (color: string, dash: number[]) => ({ line: [color], width: 2, dash });
    return [
      ...names.map((label, i) => ({
        label,
        swatch: { ...slope(LEVELS[i] as string), dots: i + 1 },
      })),
      { label: "pisteUnknown", swatch: slope(UNKNOWN) },
      {
        label: "pisteNordic",
        from: 10,
        swatch: { line: [UNKNOWN], width: 1.4, casing: CASING, double: true },
      },
      { label: "pisteSled", from: 11, swatch: trail(c.sled, DASH.sled) },
      { label: "pisteHike", from: 11, swatch: trail(c.hike, DASH.hike) },
      { label: "legendTour", from: 11, swatch: trail(c.tour, DASH.tour) },
      lift(look),
      {
        label: "legendDragLift",
        from: 11,
        swatch: { ...trail(c.lift, DASH.snowLift), width: 1.4 },
      },
    ];
  },
};
