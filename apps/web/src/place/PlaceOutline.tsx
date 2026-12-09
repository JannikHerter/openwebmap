import type { FilterSpecification, LayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import { useEffect } from "react";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import type { Place } from "../search/photon.ts";
import { useAppState } from "../state.tsx";

/** Outlines of the admin boundaries (scripts/data/build-overlays.sh → boundaries.pmtiles). */
const SOURCE = "owm-place-outline";
const CASING = "owm-place-outline-casing";
const LINE = "owm-place-outline";

/**
 * The key of a place's outline in the tiles ("r964239"). Only boundary relations and closed
 * ways are in them: a node (a shop, a village's label point) has none.
 */
export function outlineKey(place: Place | undefined): string | undefined {
  const osm = place?.osm;
  if (!osm || osm.type === "node") return undefined;
  return `${osm.type === "relation" ? "r" : "w"}${osm.id}`;
}

function layers(key: string): LayerSpecification[] {
  const filter: FilterSpecification = ["==", ["get", "osm"], key];
  const meta = { "owm:below-labels": true };
  const common = { source: SOURCE, "source-layer": "boundaries", filter, metadata: meta } as const;
  return [
    {
      id: CASING,
      type: "line",
      ...common,
      layout: { "line-join": "round" },
      // white under the dashes: readable on the map, in dark mode and on aerial photos
      paint: { "line-color": "#ffffff", "line-opacity": 0.85, "line-width": 4 },
    },
    {
      id: LINE,
      type: "line",
      ...common,
      layout: { "line-join": "round" },
      // the selected place's pin colour (.marker.pin)
      paint: { "line-color": "#dc2626", "line-width": 2, "line-dasharray": [2, 1.5] },
    },
  ];
}

function remove(map: MapLibreMap) {
  for (const id of [LINE, CASING]) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(SOURCE)) map.removeSource(SOURCE);
}

/** The selected city's, district's or country's boundary, dashed, as Google Maps shows it. */
export function PlaceOutline() {
  const map = useMap();
  const { view, place } = useAppState();
  const key = view === "place" ? outlineKey(place) : undefined;
  useEffect(() => {
    if (!map || !key) return;
    const add = () => {
      if (!map.getSource(SOURCE))
        map.addSource(SOURCE, {
          type: "vector",
          url: `pmtiles://${window.location.origin}/tiles/boundaries.pmtiles`,
        });
      const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
      for (const layer of layers(key)) if (!map.getLayer(layer.id)) map.addLayer(layer, before);
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      remove(map);
    };
  }, [map, key]);
  return null;
}
