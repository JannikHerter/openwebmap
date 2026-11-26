import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef } from "react";
import type { LngLat } from "../lib/geo.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { mapPadding, useSheetHeight } from "../ui/layout.ts";
import { gl } from "./gl.ts";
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
      placeMarker.current = new gl.Marker({
        element: markerElement("pin"),
        anchor: "bottom",
      })
        .setLngLat(anchor.lngLat)
        .addTo(map);
      return;
    }
    // "reachable within": the starting point of the area
    if (view === "reach" && place) {
      placeMarker.current = new gl.Marker({
        element: markerElement("pin"),
        anchor: "bottom",
      })
        .setLngLat(place.lngLat)
        .addTo(map);
      return;
    }
    if (view !== "place" || !place) return;
    placeMarker.current = new gl.Marker({ element: markerElement("pin"), anchor: "bottom" })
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

  // On phones the sheet grows to its height after the camera moved: if it now covers the
  // place's pin, bring the pin back into the part of the map that is still visible.
  const shownPlace = useRef<{ view: string; lngLat?: LngLat }>({ view });
  shownPlace.current = { view, ...(place ? { lngLat: place.lngLat } : {}) };
  const recentreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSheetChange = useCallback(() => {
    clearTimeout(recentreTimer.current);
    recentreTimer.current = setTimeout(() => {
      const { view: v, lngLat } = shownPlace.current;
      if (!map || v !== "place" || !lngLat) return;
      const padding = mapPadding(40);
      const { x, y } = map.project(lngLat);
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const { top = 0, bottom = 0, left = 0, right = 0 } = padding;
      const hidden = y > h - bottom || y < top || x < left || x > w - right;
      if (hidden) map.easeTo({ center: lngLat, padding, duration: 300 });
    }, 150);
  }, [map]);
  useSheetHeight(onSheetChange);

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
      const marker = new gl.Marker({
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
