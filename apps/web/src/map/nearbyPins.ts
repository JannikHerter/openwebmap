import type { Map as MapLibreMap } from "maplibre-gl";

/**
 * The pins with names of a list of places: the nearby list and "Ask the map". One list is open at
 * a time, so they share the source, and what the map does with a tap on it (MapInteractions.tsx).
 */
export const PINS = "owm-nearby";
export const PIN_DOTS = "owm-nearby-dots";

/** `open` false: the quieter colour (closed; not everything asked for fits). */
export function addPins(map: MapLibreMap) {
  if (map.getSource(PINS)) return;
  map.addSource(PINS, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "id",
  });
  map.addLayer({
    id: PIN_DOTS,
    type: "circle",
    source: PINS,
    paint: {
      "circle-radius": ["case", ["boolean", ["feature-state", "hover"], false], 10, 7],
      "circle-color": ["case", ["get", "open"], "#ea580c", "#9a6b4f"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "owm-nearby-labels",
    type: "symbol",
    source: PINS,
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-max-width": 9,
      "text-optional": true,
    },
    paint: {
      "text-color": "#9a3412",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
    },
  });
}

export function removePins(map: MapLibreMap) {
  for (const id of ["owm-nearby-labels", PIN_DOTS]) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(PINS)) map.removeSource(PINS);
}
