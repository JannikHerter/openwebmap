import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { mapPadding, useSheetHeight } from "../ui/layout.ts";
import { gl } from "./gl.ts";
import { routePin } from "./MapInteractions.tsx";
import { prepareView, useMap } from "./MapView.tsx";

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
  const placeMarker = useRef<maplibregl.Marker | null>(null);
  const lastFlown = useRef<string | undefined>(undefined);

  // The initial URL can identify a place without including a camera. On a fresh
  // page there is no previous map to fly from.
  const [linked] = useState(() => (view === "place" && !location.hash ? place?.id : undefined));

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
      const duration = lastFlown.current === undefined && linked === place.id ? 0 : 800;
      lastFlown.current = place.id;
      const padding = mapPadding(40);
      if (place.bbox && place.bbox[2] - place.bbox[0] > 0.01) {
        map.fitBounds(
          [
            [place.bbox[0], place.bbox[1]],
            [place.bbox[2], place.bbox[3]],
          ],
          { padding, duration, maxZoom: 15 },
        );
      } else if (!map.getBounds().contains(place.lngLat) || map.getZoom() < 14) {
        const zoom = Math.max(map.getZoom(), 16);
        prepareView(place.lngLat, zoom);
        map.flyTo({
          center: place.lngLat,
          zoom,
          padding,
          duration,
        });
      }
    }
  }, [map, view, place, anchor, linked]);

  // On phones the sheet grows to its height after the camera moved: if it now covers the
  // place's pin, bring the pin back into the part of the map that is still visible.
  const shownPlace = useRef<{ view: string; lngLat?: LngLat }>({ view });
  shownPlace.current = { view, ...(place ? { lngLat: place.lngLat } : {}) };
  const recentreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSheetChange = useCallback(
    function afterResize() {
      clearTimeout(recentreTimer.current);
      recentreTimer.current = setTimeout(() => {
        const { view: v, lngLat } = shownPlace.current;
        if (!map || v !== "place" || !lngLat) return;
        // Changing the padding with easeTo interrupts a flight to the selected place.
        // Let the zoom finish before checking whether the pin needs to move.
        if (map.isMoving()) {
          map.once("moveend", afterResize);
          return;
        }
        const padding = mapPadding(40);
        const { x, y } = map.project(lngLat);
        const { clientWidth: w, clientHeight: h } = map.getContainer();
        const { top = 0, bottom = 0, left = 0, right = 0 } = padding;
        const hidden = y > h - bottom || y < top || x < left || x > w - right;
        if (hidden) map.easeTo({ center: lngLat, padding, duration: 300 });
      }, 150);
    },
    [map],
  );
  useSheetHeight(onSheetChange);
  useEffect(
    () => () => {
      clearTimeout(recentreTimer.current);
      map?.off("moveend", onSheetChange);
    },
    [map, onSheetChange],
  );

  if (view !== "directions" && view !== "navigating") return null;
  return waypoints.map((wp, index) => {
    if (!wp || (index === 0 && wp.isMyLocation && view === "navigating")) return null;
    return (
      <WaypointMarker
        // biome-ignore lint/suspicious/noArrayIndexKey: each stop has a marker, even at the same place
        key={index}
        at={wp.lngLat}
        index={index}
        last={index === waypoints.length - 1}
        draggable={view === "directions"}
      />
    );
  });
}

/** A delayed address mustn't recreate the marker in the middle of the next drag. */
function WaypointMarker({
  at,
  index,
  last,
  draggable,
}: {
  at: LngLat;
  index: number;
  last: boolean;
  draggable: boolean;
}) {
  const map = useMap();
  const dispatch = useDispatch();
  useEffect(() => {
    if (!map) return;
    const element =
      index === 0
        ? markerElement("start")
        : last
          ? markerElement("pin end")
          : markerElement("via", String(index));
    const marker = new gl.Marker({
      element,
      anchor: last ? "bottom" : "center",
      draggable,
    })
      .setLngLat(at)
      .addTo(map);
    marker.on("dragend", () => {
      const { lng, lat } = marker.getLngLat();
      routePin([lng, lat], dispatch, (place) => ({ type: "setWaypoint", index, place }));
    });
    return () => {
      marker.remove();
    };
  }, [map, at, index, last, draggable, dispatch]);
  return null;
}
