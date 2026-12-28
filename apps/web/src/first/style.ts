/** Build time only: the layers of the map's style that the start map can draw. */
import { buildStyle } from "../map/style.ts";
import type { FirstLayer } from "./draw.ts";

/** Names whose size and place MapLibre works out as `Drawing` does. */
const NAMES = new Set(["places_locality", "places_country"]);
const LOOK = {
  background: ["background-color"],
  fill: ["fill-color", "fill-opacity", "fill-outline-color"],
  line: [
    "line-color",
    "line-width",
    "line-opacity",
    "line-dasharray",
    "line-join",
    "line-cap",
    "line-sort-key",
  ],
  symbol: [
    "symbol-sort-key",
    "icon-image",
    "icon-size",
    "text-size",
    "text-padding",
    "text-max-width",
    "text-variable-anchor",
    "text-radial-offset",
    "text-transform",
    "text-letter-spacing",
    "text-color",
    "text-halo-color",
    "text-halo-width",
  ],
};

export function firstStyle(dark: boolean): FirstLayer[] {
  const style = buildStyle({
    dark,
    base: "map",
    terrain: false,
    terrain3d: false,
    lite: false,
    hiking: false,
    cycling: false,
    indoor: false,
    transit: false,
    globe: false,
    origin: "",
  } as Parameters<typeof buildStyle>[0]);
  const layers: FirstLayer[] = [];
  for (const layer of style.layers) {
    const { type } = layer;
    if (!(type === "background" || type === "fill" || type === "line" || NAMES.has(layer.id)))
      continue;
    if (type !== "background" && "source" in layer && layer.source !== "protomaps") continue;
    if (layer.layout?.visibility === "none") continue;
    const all = { ...layer.paint, ...layer.layout } as Record<string, unknown>;
    const look = Object.fromEntries(
      LOOK[type as keyof typeof LOOK].flatMap((name) =>
        all[name] === undefined ? [] : [[name, all[name]]],
      ),
    );
    layers.push({
      id: layer.id,
      type: type as FirstLayer["type"],
      ...("source-layer" in layer && layer["source-layer"] ? { from: layer["source-layer"] } : {}),
      ...(layer.minzoom ? { minzoom: layer.minzoom } : {}),
      ...("filter" in layer && layer.filter ? { filter: layer.filter } : {}),
      look,
    });
  }
  return layers;
}
