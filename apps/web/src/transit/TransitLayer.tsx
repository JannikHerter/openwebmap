import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef } from "react";
import { bboxOf } from "../lib/geo.ts";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { fitTrip, questionOpen, useSheetHeight } from "../ui/layout.ts";
import type { TransitItinerary } from "./motis.ts";

const SOURCE = "owm-transit";
const STOPS = "owm-transit-stops";
const EMPTY = { type: "FeatureCollection" as const, features: [] };

function ensureLayers(map: maplibregl.Map) {
  if (map.getSource(SOURCE)) return;
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  const meta = { "owm:below-labels": true };
  map.addSource(SOURCE, { type: "geojson", data: EMPTY });
  map.addSource(STOPS, { type: "geojson", data: EMPTY });
  // walking: dashed grey
  map.addLayer(
    {
      id: "owm-transit-walk",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#64748b",
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 15, 5],
        "line-dasharray": [0.1, 1.8],
      },
    },
    before,
  );
  // a bike or scooter (shared or one's own): solid teal; the drive to a P+R car park: grey
  map.addLayer(
    {
      id: "owm-transit-rental",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["in", ["get", "kind"], ["literal", ["rental", "bike", "car"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", ["get", "kind"], "car", "#475569", "#0d9488"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 15, 6],
      },
    },
    before,
  );
  // vehicles: the line's colour on a white casing, so dark and light colours both show
  map.addLayer(
    {
      id: "owm-transit-casing",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["==", ["get", "kind"], "transit"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 6, 14, 11],
      },
    },
    before,
  );
  map.addLayer(
    {
      id: "owm-transit-line",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["==", ["get", "kind"], "transit"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 7],
      },
    },
    before,
  );
  // where you get on, change and get off
  map.addLayer({
    id: "owm-transit-stops",
    type: "circle",
    source: STOPS,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 3.5, 15, 6],
      "circle-color": "#ffffff",
      "circle-stroke-color": ["get", "color"],
      "circle-stroke-width": 2.5,
    },
  });
  map.addLayer({
    id: "owm-transit-stop-labels",
    type: "symbol",
    source: STOPS,
    minzoom: 11,
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-anchor": "left",
      "text-offset": [0.9, 0],
      "text-optional": true,
    },
    paint: { "text-color": "#1f2937", "text-halo-color": "#ffffff", "text-halo-width": 2 },
  });
}

/** GeoJSON of an itinerary's legs (exported for tests). */
export function itineraryFeatures(it: TransitItinerary | undefined) {
  if (!it) return { lines: EMPTY, stops: EMPTY };
  const lines = {
    type: "FeatureCollection" as const,
    features: it.legs
      .filter((l) => l.shape.length >= 2)
      .map((l) => ({
        type: "Feature" as const,
        properties: {
          kind: l.kind,
          color: l.color ?? "#64748b",
        },
        geometry: { type: "LineString" as const, coordinates: l.shape },
      })),
  };
  // pickup and return only without transit: beside a stop, its name would be there twice
  const marked = it.legs.some((l) => l.kind === "transit") ? "transit" : "rental";
  const stops = {
    type: "FeatureCollection" as const,
    features: it.legs
      .filter((l) => l.kind === marked)
      .flatMap((l) =>
        [l.from, l.to].map((s) => ({
          type: "Feature" as const,
          properties: {
            name: l.kind === "rental" && s.name === "END" ? "" : s.name,
            color: l.kind === "rental" ? "#0d9488" : (l.color ?? "#475569"),
          },
          geometry: { type: "Point" as const, coordinates: s.lngLat },
        })),
      ),
  };
  return { lines, stops };
}

/** Draws the selected public transport itinerary and fits the map to it. */
export function TransitLayer() {
  const map = useMap();
  const state = useAppState();
  const { view } = state;
  const { itineraries, selectedRoute } = state.rentals ?? state;
  const itinerary =
    view === "directions" && (state.rentals || state.mode === "transit")
      ? itineraries[selectedRoute]
      : undefined;
  const fittedFor = useRef<string | undefined>(undefined);
  const bounds = useRef<[number, number, number, number] | undefined>(undefined);
  const viewRef = useRef(view);
  viewRef.current = view;

  const fit = useCallback(
    (duration: number) => {
      const b = bounds.current;
      if (!map || !b) return;
      fitTrip(map, b, { duration });
    },
    [map],
  );

  // Empty GeoJSON sources still put work on the map workers at every zoom. Create them
  // only for a trip, and clear the last trip when leaving public transport.
  const visible = !!itinerary;
  useEffect(() => {
    if (!map || !visible) return;
    ensureLayers(map);
    const onStyle = () => ensureLayers(map);
    map.on("style.load", onStyle);
    return () => {
      map.off("style.load", onStyle);
    };
  }, [map, visible]);

  useEffect(() => {
    if (!map) return;
    const { lines, stops } = itineraryFeatures(itinerary);
    updateOverlay(
      map,
      SOURCE,
      ["owm-transit-walk", "owm-transit-rental", "owm-transit-casing", "owm-transit-line"],
      lines,
    );
    updateOverlay(map, STOPS, ["owm-transit-stops", "owm-transit-stop-labels"], stops);
    if (!itinerary) {
      fittedFor.current = undefined;
      bounds.current = undefined;
      return;
    }
    if (fittedFor.current === itinerary.id) return;
    fittedFor.current = itinerary.id;
    bounds.current = bboxOf(itinerary.legs.flatMap((l) => l.shape));
    fit(600);
  }, [map, itinerary, fit]);

  // refit when the sidebar / bottom sheet changes size
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSheetChange = useCallback(() => {
    if (questionOpen()) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (viewRef.current === "directions") fit(300);
    }, 150);
  }, [fit]);
  useSheetHeight(onSheetChange);

  return null;
}
