import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo } from "react";
import { useDark } from "../lib/theme.ts";
import { useMap } from "../map/MapView.tsx";
import { useAppState } from "../state.tsx";
import {
  placesShown,
  SAVED_LAYER,
  SAVED_MIN_ZOOM,
  SAVED_NAMES_LAYER,
  type ShownPlace,
} from "./savedOnMap.ts";
import { tidyHidden, useHiddenLists, useSaved } from "./savedStore.ts";

const EVENTS_LAYER = "owm-events-icon";
const NONE: ShownPlace[] = [];
/** The disc's diameter on the map, with room around it for its shadow. */
const SIZE = 28;

const imageOf = (icon: string) => `owm-saved-${icon}`;

/** An emoji on a disc, drawn here: no sprite has every emoji a list can have. */
function addIcon(map: MapLibreMap, icon: string) {
  const id = imageOf(icon);
  if (map.hasImage(id)) return;
  const ratio = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE * ratio;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  ctx.beginPath();
  ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 3, 0, 2 * Math.PI);
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 2 * ratio;
  ctx.shadowOffsetY = 0.5 * ratio;
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.shadowColor = "transparent";
  // (a colour inside the white edge: plates, cups and beds are white themselves)
  ctx.beginPath();
  ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 4.5, 0, 2 * Math.PI);
  ctx.fillStyle = "#bfdbfe";
  ctx.fill();
  ctx.fillStyle = "#111827";
  ctx.font = `14px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = "center";
  // by what is drawn: fonts place an emoji's box at different heights
  const box = ctx.measureText(icon);
  const middle = (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2;
  ctx.fillText(icon, SIZE / 2, SIZE / 2 + middle);
  map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: ratio });
}

function draw(map: MapLibreMap, places: ShownPlace[], dark: boolean, open: boolean) {
  for (const icon of new Set(places.map((p) => p.icon))) addIcon(map, icon);
  const data = {
    type: "FeatureCollection" as const,
    features: places.map(({ place, icon, name }, order) => ({
      type: "Feature" as const,
      properties: { id: place.id, icon: imageOf(icon), name, order },
      geometry: { type: "Point" as const, coordinates: place.lngLat },
    })),
  };
  const source = map.getSource(SAVED_LAYER) as GeoJSONSource | undefined;
  if (source) source.setData(data);
  // (nothing saved: no layer to lay out)
  else if (!places.length) return;
  else map.addSource(SAVED_LAYER, { type: "geojson", data });
  if (!map.getLayer(SAVED_LAYER)) {
    map.addLayer(
      {
        id: SAVED_LAYER,
        type: "symbol",
        source: SAVED_LAYER,
        layout: {
          "icon-image": ["get", "icon"],
          // Labels of the map make room for them, and of two on one spot the first is drawn: a
          // place with the user's own label, then the newest
          "symbol-sort-key": ["get", "order"],
          "icon-padding": 0,
        },
      },
      // (a traffic report on it opens first, so it is drawn on top too)
      map.getLayer(EVENTS_LAYER) ? EVENTS_LAYER : undefined,
    );
    map.addLayer(
      {
        id: SAVED_NAMES_LAYER,
        type: "symbol",
        source: SAVED_LAYER,
        minzoom: 13,
        layout: {
          "symbol-sort-key": ["get", "order"],
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 12,
          // (just below the icon's box: a name that touches it would not be drawn)
          "text-offset": [0, 1.3],
          "text-padding": 1,
          "text-anchor": "top",
          "text-max-width": 9,
        },
        paint: { "text-halo-width": 1.5 },
      },
      SAVED_LAYER,
    );
  }
  // an open list is seen whole: from any zoom, also where its places are close together
  map.setLayerZoomRange(SAVED_LAYER, open ? 0 : SAVED_MIN_ZOOM, 24);
  map.setLayoutProperty(SAVED_LAYER, "icon-overlap", open ? "always" : "never");
  // (again when the theme changes: the layer is carried over into the other style)
  map.setPaintProperty(SAVED_NAMES_LAYER, "text-color", dark ? "#fde68a" : "#854d0e");
  map.setPaintProperty(SAVED_NAMES_LAYER, "text-halo-color", dark ? "#111827" : "#ffffff");
}

/**
 * The user's saved places on the map, each with the emoji of its list, from a middle zoom on
 * (from any while a list is open). Not while navigating: there only the way counts.
 */
export function SavedLayer() {
  const map = useMap();
  const { view, savedList } = useAppState();
  const [saved] = useSaved();
  const [hidden] = useHiddenLists();
  const dark = useDark();
  const navigating = view === "navigating";
  const places = useMemo(
    () => (navigating ? NONE : placesShown(saved, hidden)),
    [saved, hidden, navigating],
  );
  const listOpen = view === "saved" && savedList !== undefined;

  useEffect(() => {
    tidyHidden();
  }, []);
  useEffect(() => {
    if (!map) return;
    const again = () => draw(map, places, dark, listOpen);
    again();
    map.on("style.load", again);
    return () => {
      map.off("style.load", again);
    };
  }, [map, places, dark, listOpen]);
  return null;
}
