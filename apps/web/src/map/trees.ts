import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";

/**
 * How the mapped trees are drawn on a tilted map (docs/data-sources/trees.md; Android:
 * map/TreeLayer.kt, with the same numbers): flat crowns on the ground. Standing ones were tried;
 * an avenue's hid the avenue.
 */
export const TREE_SOURCE = "owm-trees";
export const TREE_TILES = "/tiles/trees.pmtiles";
/** The first basemap layer above the flat buildings: ways and streets are drawn over the trees. */
export const ABOVE_TREES = "roads_runway";

/** A length in metres of the Mercator map (`r` of the tiles) in pixels. */
const pixels = (metres: ExpressionSpecification | number): ExpressionSpecification => {
  const at = (zoom: number): ExpressionSpecification => [
    "*",
    metres,
    (512 * 2 ** zoom) / 40_075_017,
  ];
  return ["interpolate", ["exponential", 2], ["zoom"], 17, at(17), 24, at(24)];
};

export function treeLayers(dark: boolean, minzoom: number): LayerSpecification[] {
  const color = dark ? "#2f5d43" : "#8fc08a";
  const shared = { source: TREE_SOURCE, minzoom, metadata: { "owm:below-labels": true } };
  return [
    {
      ...shared,
      id: "owm-tree-rows",
      type: "line",
      "source-layer": "rows",
      layout: { "line-cap": "round", "line-join": "round" },
      // as wide as a crown of unknown size
      paint: { "line-color": color, "line-opacity": 0.5, "line-width": pixels(6) },
    },
    {
      ...shared,
      id: "owm-trees",
      type: "circle",
      "source-layer": "trees",
      paint: {
        "circle-color": color,
        "circle-opacity": 0.7,
        "circle-pitch-alignment": "map",
        "circle-pitch-scale": "map",
        // no size mapped: a small one, about 4 m wide in the middle of Europe
        "circle-radius": pixels(["coalesce", ["get", "r"], 3]),
      },
    },
  ];
}
