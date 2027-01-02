import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { cancelParkedLocation, editParked, PARKED_ID, useMovingParked } from "../parking/parked.ts";
import { tripShown, useAppState, useDispatch } from "../state.tsx";
import {
  fitPadding,
  fitWhenTaller,
  mapPadding,
  sheetDownForPhotoOrSign,
  underPanel,
  useSheetHeight,
} from "../ui/layout.ts";
import { usePanelView } from "../ui/tripCard.ts";
import { gl } from "./gl.ts";
import { routePin } from "./MapInteractions.tsx";
import { prepareView, useMap } from "./MapView.tsx";

function markerElement(className: string, label?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `marker ${className}`;
  if (label) el.textContent = label;
  return el;
}

/** On the events of the camera moves made here, to the pin. Every other move leads elsewhere. */
const TO_PIN = { toPin: true };
/** … and of the one that only brings the pin back into view: what was fitted still is to be. */
const PIN_BACK = { ...TO_PIN, keepsFit: true };

/** Selected place and route waypoints. Waypoints can be dragged. */
export function Markers() {
  const map = useMap();
  const state = useAppState();
  const { view, place, pendingLabel, waypoints, anchor, addPlace, overTrip } = state;
  const panelView = usePanelView();
  const dispatch = useDispatch();
  const movingParked = useMovingParked() && place?.id === PARKED_ID;
  const placeMarker = useRef<maplibregl.Marker | null>(null);
  const lastFlown = useRef<string | undefined>(undefined);
  // the form of "Add a missing place" the map last flew to (each opening has its own id)
  const addPlaceFlown = useRef<number | undefined>(undefined);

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
    // "Add a missing place": its pin, dragged (or the map tapped, MapInteractions) to the spot,
    // until the note is sent
    if (view === "addPlace" && addPlace) {
      const marker = new gl.Marker({
        element: markerElement("pin"),
        anchor: "bottom",
        draggable: !addPlace.sent && !addPlace.sending,
      })
        .setLngLat(addPlace.lngLat)
        .addTo(map);
      marker.on("dragend", () => {
        const { lng, lat } = marker.getLngLat();
        dispatch({ type: "moveAddPlace", lngLat: [lng, lat] });
      });
      placeMarker.current = marker;
      // close enough to put it on an entrance, once when the form opens. Not from a search:
      // its pin is only the map's centre, the user finds the place on the map first.
      if (addPlaceFlown.current !== addPlace.form) {
        addPlaceFlown.current = addPlace.form;
        if (addPlace.placed && (!map.getBounds().contains(addPlace.lngLat) || map.getZoom() < 17))
          map.flyTo(
            {
              center: addPlace.lngLat,
              zoom: Math.max(map.getZoom(), 17),
              padding: mapPadding(40),
              duration: 800,
            },
            TO_PIN,
          );
      }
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
    if (view !== "place") return;
    const selected = place ?? pendingLabel;
    if (!selected) return;
    const marker = new gl.Marker({
      // (another colour than the destination's pin beside it)
      element: markerElement(overTrip ? "pin over-trip" : "pin"),
      anchor: "bottom",
      draggable: movingParked,
    })
      .setLngLat(selected.lngLat)
      .addTo(map);
    placeMarker.current = marker;
    // A fix during the drag would replace the marker before it can fire dragend.
    if (movingParked) marker.on("dragstart", cancelParkedLocation);
    marker.on("dragend", () => {
      const { lng, lat } = marker.getLngLat();
      editParked({ lngLat: [lng, lat] });
    });
    if (!place) return;
    if (lastFlown.current !== place.id) {
      const duration = lastFlown.current === undefined && linked === place.id ? 0 : 800;
      lastFlown.current = place.id;
      // over a trip, the map stays where the trip and the place are in view
      const seen = map.getBounds().contains(place.lngLat) && !underPanel(map.project(place.lngLat));
      if (overTrip && seen) return;
      const { bbox } = place;
      if (bbox && bbox[2] - bbox[0] > 0.01) {
        fitWhenTaller(map, () =>
          map.fitBounds(bbox, { ...fitPadding(map), duration, maxZoom: 15 }, TO_PIN),
        );
      } else if (!map.getBounds().contains(place.lngLat) || map.getZoom() < 14) {
        const zoom = Math.max(map.getZoom(), 16);
        prepareView(place.lngLat, zoom);
        map.flyTo({ center: place.lngLat, zoom, padding: mapPadding(40), duration }, TO_PIN);
      }
    }
  }, [map, view, place, pendingLabel, anchor, linked, addPlace, overTrip, movingParked, dispatch]);

  // On phones the sheet grows to its height after the camera moved: if it now covers the
  // place's pin (or the pin of "Add a missing place"), bring the pin back into the part of
  // the map that is still visible. Not when the camera was sent elsewhere since the sheet
  // changed, or is on its way there: the user dragged or zoomed the map, asked for a floor
  // plan or for their own position.
  const shownPlace = useRef<{ view: string; lngLat?: LngLat }>({ view });
  const pinned = view === "addPlace" ? addPlace?.lngLat : place?.lngLat;
  // (not under a small card: the panel beside it is the directions', which change on their own)
  shownPlace.current = { view: panelView, ...(pinned ? { lngLat: pinned } : {}) };
  const sentElsewhere = useRef(false);
  useEffect(() => {
    if (!map) return;
    let following = false;
    const onMoveStart = (e: { type: string; toPin?: boolean; geolocateSource?: boolean }) => {
      // a new size of the map fires this too, without a move
      if (!map.isMoving()) return;
      // "Center on my location" is asked for once: the positions after it only follow
      if (!(e.geolocateSource && following)) sentElsewhere.current = !e.toPin;
      // (as MapLibre's control does: a move that zooms, like a flight, doesn't end that)
      following = !!e.geolocateSource || (following && map.isZooming());
    };
    map.on("movestart", onMoveStart);
    return () => {
      map.off("movestart", onMoveStart);
    };
  }, [map]);
  const recentreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showPin = useCallback(
    function afterResize() {
      clearTimeout(recentreTimer.current);
      recentreTimer.current = setTimeout(() => {
        const { view: v, lngLat } = shownPlace.current;
        if (!map || (v !== "place" && v !== "addPlace") || !lngLat || sentElsewhere.current) return;
        if (sheetDownForPhotoOrSign()) return;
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
        if (hidden) map.easeTo({ center: lngLat, padding, duration: 300 }, PIN_BACK);
      }, 150);
    },
    [map],
  );
  const onSheetChange = useCallback(() => {
    if (sheetDownForPhotoOrSign()) return;
    if (!map?.isMoving()) sentElsewhere.current = false;
    showPin();
  }, [map, showPin]);
  useSheetHeight(onSheetChange);
  useEffect(
    () => () => {
      clearTimeout(recentreTimer.current);
      map?.off("moveend", showPin);
    },
    [map, showPin],
  );

  if (!tripShown(state) && view !== "navigating") return null;
  return waypoints.map((wp, index) => {
    if (!wp || (index === 0 && wp.isMyLocation && view === "navigating")) return null;
    return (
      <WaypointMarker
        // biome-ignore lint/suspicious/noArrayIndexKey: each stop has a marker, even at the same place
        key={index}
        at={wp.lngLat}
        index={index}
        last={index === waypoints.length - 1}
        draggable={panelView === "directions"}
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
      routePin([lng, lat], dispatch, (place) => ({
        type: "setWaypoint",
        index,
        place,
        moved: true,
      }));
    });
    return () => {
      marker.remove();
    };
  }, [map, at, index, last, draggable, dispatch]);
  return null;
}
