import { useEffect } from "react";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { tripShown, useAppState, useDispatch } from "../state.tsx";
import { PARKED_ID, parkedPlace, useParked } from "./parked.ts";
import "./parked.css";

/**
 * The parked car on the map; a tap opens its card, which has the usual pin instead. Keeps that
 * card (also the small one over a trip) where the car is.
 */
export function ParkedMarker() {
  const map = useMap();
  const [spot] = useParked();
  const state = useAppState();
  const { view, place } = state;
  const dispatch = useDispatch();
  const hidden =
    tripShown(state) ||
    view === "navigating" ||
    view === "addPlace" ||
    (view === "place" && place?.id === PARKED_ID);

  // moved, here or in another tab, or a page of the browser's history from before that
  const shownAt = view === "place" && place?.id === PARKED_ID ? place.lngLat.join() : undefined;
  useEffect(() => {
    if (spot && shownAt && spot.lngLat.join() !== shownAt)
      dispatch({ type: "showPlace", place: parkedPlace(spot) });
  }, [spot, shownAt, dispatch]);

  useEffect(() => {
    if (!map || !spot || hidden) return;
    const el = document.createElement("button");
    el.type = "button";
    el.className = "marker parked-car-marker";
    el.textContent = "P";
    el.title = t("parkedCar");
    el.setAttribute("aria-label", t("parkedCar"));
    el.addEventListener("click", (e) => {
      // not also a tap on the map below
      e.stopPropagation();
      dispatch({ type: "showPlace", place: parkedPlace(spot) });
    });
    const marker = new gl.Marker({ element: el }).setLngLat(spot.lngLat).addTo(map);
    return () => void marker.remove();
  }, [map, spot, hidden, dispatch]);
  return null;
}
