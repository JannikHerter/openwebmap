import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { LngLat } from "../lib/geo.ts";
import { useAppState, useDispatch } from "../state.tsx";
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
  const { view, place, waypoints } = useAppState();
  const dispatch = useDispatch();
  const placeMarker = useRef<maplibregl.Marker | null>(null);
  const waypointMarkers = useRef<maplibregl.Marker[]>([]);
  const lastFlown = useRef<string | undefined>(undefined);

  // Selected place
  useEffect(() => {
    if (!map) return;
    placeMarker.current?.remove();
    placeMarker.current = null;
    if (view !== "place" || !place) return;
    placeMarker.current = new maplibregl.Marker({ element: markerElement("pin"), anchor: "bottom" })
      .setLngLat(place.lngLat)
      .addTo(map);
    if (lastFlown.current !== place.id) {
      lastFlown.current = place.id;
      const sidebar = window.innerWidth >= 768;
      const padding = sidebar
        ? { top: 40, bottom: 40, left: 420, right: 40 }
        : { top: 40, bottom: Math.round(window.innerHeight * 0.5), left: 20, right: 20 };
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
  }, [map, view, place]);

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
