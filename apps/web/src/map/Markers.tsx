import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { LngLat } from "../lib/geo.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { mapPadding } from "../ui/layout.ts";
import { placeAt } from "./MapInteractions.tsx";
import { useMap } from "./MapView.tsx";

function markerElement(className: string, label?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `marker ${className}`;
  if (label) el.textContent = label;
  return el;
}

/** Selected place and route waypoints. Waypoints can be dragged. */
export function Markers() {
  const map = useMap();
  const { view, place, waypoints, anchor } = useAppState();
  const dispatch = useDispatch();
  const placeMarker = useRef<maplibregl.Marker | null>(null);
  const waypointMarkers = useRef<maplibregl.Marker[]>([]);
  const lastFlown = useRef<string | undefined>(undefined);

  // Selected place
  useEffect(() => {
    if (!map) return;
    placeMarker.current?.remove();
    placeMarker.current = null;
    // nearby view opened from a place: keep that place pinned (the panel centres the map)
    if (view === "category" && anchor) {
      placeMarker.current = new maplibregl.Marker({
        element: markerElement("pin"),
        anchor: "bottom",
      })
        .setLngLat(anchor.lngLat)
        .addTo(map);
      return;
    }
    // "reachable within": the starting point of the area
    if (view === "reach" && place) {
      placeMarker.current = new maplibregl.Marker({
        element: markerElement("pin"),
        anchor: "bottom",
      })
        .setLngLat(place.lngLat)
        .addTo(map);
      return;
    }
    if (view !== "place" || !place) return;
    placeMarker.current = new maplibregl.Marker({ element: markerElement("pin"), anchor: "bottom" })
      .setLngLat(place.lngLat)
      .addTo(map);
    if (lastFlown.current !== place.id) {
      lastFlown.current = place.id;
      const padding = mapPadding(40);
      if (place.bbox && place.bbox[2] - place.bbox[0] > 0.01) {
        map.fitBounds(
          [
            [place.bbox[0], place.bbox[1]],
            [place.bbox[2], place.bbox[3]],
          ],
          { padding, duration: 800, maxZoom: 15 },
        );
      } else if (!map.getBounds().contains(place.lngLat) || map.getZoom() < 14) {
        map.flyTo({
          center: place.lngLat,
          zoom: Math.max(map.getZoom(), 16),
          padding,
          duration: 800,
        });
      }
    }
  }, [map, view, place, anchor]);

  // Waypoints
  useEffect(() => {
    if (!map) return;
    for (const m of waypointMarkers.current) m.remove();
    waypointMarkers.current = [];
    if (view !== "directions" && view !== "navigating") return;
    waypoints.forEach((wp, i) => {
      if (!wp) return;
      const isFirst = i === 0;
      const isLast = i === waypoints.length - 1;
      if (isFirst && wp.isMyLocation && view === "navigating") return;
      const element = isFirst
        ? markerElement("start")
        : isLast
          ? markerElement("pin end")
          : markerElement("via", String(i));
      const marker = new maplibregl.Marker({
        element,
        anchor: isLast ? "bottom" : "center",
        draggable: view === "directions",
      })
        .setLngLat(wp.lngLat)
        .addTo(map);
      marker.on("dragend", async () => {
        const { lng, lat } = marker.getLngLat();
        const lngLat: LngLat = [lng, lat];
        dispatch({ type: "setWaypoint", index: i, place: await placeAt(lngLat) });
      });
      waypointMarkers.current.push(marker);
    });
  }, [map, view, waypoints, dispatch]);

  return null;
}
