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
  const bounds = place?.bbox && place.bbox[2] - place.bbox[0] > 0.01 ? place.bbox : undefined;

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
      if (bounds) {
        // fitBounds adds to any padding a previous pin's flyTo left on the map.
        if (Object.values(map.getPadding()).some(Boolean)) {
          map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
        }
        map.fitBounds(bounds, { padding, duration: 800, maxZoom: 15 });
      } else if (!map.getBounds().contains(place.lngLat) || map.getZoom() < 14) {
        map.flyTo({
          center: place.lngLat,
          zoom: Math.max(map.getZoom(), 16),
          padding,
          duration: 800,
        });
      }
    }
  }, [map, view, place, anchor, bounds]);

  // The sheet can grow during the flight. Wait to check what it covers because an
  // easeTo mid-flight would stop the zoom before the city's outline is in the tiles.
  const checkPlace = useCallback(
    function checkPlace() {
      if (!map || view !== "place" || !place) return;
      if (map.isMoving()) {
        map.once("moveend", checkPlace);
        return;
      }
      const padding = mapPadding(40);
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const { top = 0, bottom = 0, left = 0, right = 0 } = padding;
      const hidden = (point: LngLat) => {
        const { x, y } = map.project(point);
        // Allow for subpixel rounding at the edges of a fitted area.
        return y > h - bottom + 1 || y < top - 1 || x < left - 1 || x > w - right + 1;
      };
      if (bounds) {
        // A late sheet can cover part of the outline even when the pin is visible.
        const [west, south, east, north] = bounds;
        if (hidden([west, south]) || hidden([east, north])) {
          map.fitBounds(bounds, { padding, linear: true, duration: 300, maxZoom: 15 });
        }
      } else if (hidden(place.lngLat)) {
        map.easeTo({ center: place.lngLat, padding, duration: 300 });
      }
    },
    [map, view, place, bounds],
  );
  const recentreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSheetChange = useCallback(() => {
    clearTimeout(recentreTimer.current);
    recentreTimer.current = setTimeout(checkPlace, 150);
  }, [checkPlace]);
  useSheetHeight(onSheetChange);
  useEffect(() => {
    return () => {
      clearTimeout(recentreTimer.current);
      map?.off("moveend", checkPlace);
    };
  }, [map, checkPlace]);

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
