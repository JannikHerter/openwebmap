import type { KeyItem } from "../ui/LayerLegend.tsx";
import { CONTOUR_STEPS } from "./contourSteps.ts";
import {
  CONTOUR_SOURCE,
  contourColor,
  NETWORK_WIDTHS,
  OVERLAY_SOURCE,
  ROUTE_KINDS,
} from "./style.ts";
import { TRANSIT_COLORS, TRANSIT_SOURCE } from "./transitLayer.ts";

/** The look of the map: its own light or dark one, or drawn over aerial photos. */
export type MapLook = "light" | "dark" | "satellite";

export interface LegendLayer {
  source: string;
  /** Style layers that show whether there is anything in view. */
  layers: string[];
  /** Nothing is drawn below this zoom. */
  from: number;
  key: (look: MapLook) => KeyItem[];
}

const routes = (kind: "hiking" | "cycling"): LegendLayer => ({
  source: OVERLAY_SOURCE,
  layers: [`owm-routes-${kind}`, `owm-junctions-${kind}`],
  from: 5,
  key: (look) => {
    const { color, dark } = ROUTE_KINDS[kind];
    const line = (width: number) => ({ line: [look === "light" ? color : dark], width: 2 * width });
    return [
      { label: "legendLongRoute", from: 5, swatch: line(NETWORK_WIDTHS.long) },
      { label: "networkRegional", from: 8, swatch: line(NETWORK_WIDTHS.regional) },
      { label: "networkLocal", from: 10, swatch: line(NETWORK_WIDTHS.local) },
      { label: "legendJunction", from: 11, swatch: { box: color } },
    ];
  },
});

/**
 * What the lines and symbols of the style's own map layers mean, in the colours the style draws
 * them in (docs/data-sources/map-layers.md#legends-and-states).
 */
export const LEGEND_LAYERS = {
  transit: {
    source: TRANSIT_SOURCE,
    layers: ["owm-pt-urban", "owm-pt-rail", "owm-pt-bus", "owm-pt-ferry", "owm-pt-stops"],
    from: 5,
    key: (look) => {
      const c = TRANSIT_COLORS[look === "light" ? "light" : "dark"];
      return [
        {
          label: "legendLongDistance",
          from: 5,
          swatch: { line: [c.rail], width: 4.5, casing: c.casing },
        },
        {
          label: "legendRegionalTrain",
          from: 7,
          swatch: { line: [c.rail], width: 2.5, casing: c.casing },
        },
        { label: "legendUrban", from: 8, swatch: { line: c.sample, width: 3, casing: c.casing } },
        { label: "ptFerry", from: 8, swatch: { line: [c.ferry], width: 2, dash: true } },
        { label: "legendStop", from: 9, swatch: { dot: c.stop, ring: c.stopRing } },
        { label: "ptBus", from: 12, swatch: { line: [c.bus], width: 1.6 } },
      ];
    },
  },
  hiking: routes("hiking"),
  cycling: routes("cycling"),
  contours: {
    source: CONTOUR_SOURCE,
    layers: ["owm-contour-lines"],
    from: 11,
    key: (look) => {
      const line = [contourColor(look !== "light", look === "satellite")];
      return Object.entries(CONTOUR_STEPS).flatMap(([zoom, [minor, major]]) => {
        const from = Number(zoom);
        const at = { label: "legendEvery" as const, from, ...(from < 14 ? { to: from + 1 } : {}) };
        return [
          { ...at, n: minor, swatch: { line, width: 1 } },
          { ...at, n: major, swatch: { line, width: 2 } },
        ];
      });
    },
  },
  // (its floors are plain, and the floor picker says which one it is)
  indoor: { source: OVERLAY_SOURCE, layers: ["owm-indoor-hit"], from: 17, key: () => [] },
} satisfies Record<string, LegendLayer>;

export type LegendLayerId = keyof typeof LEGEND_LAYERS;
