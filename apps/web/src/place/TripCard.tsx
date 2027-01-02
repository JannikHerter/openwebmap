import { useEffect, useRef } from "react";
import { AddStopButton, useAddStop } from "../directions/AddStop.tsx";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { AddressText } from "../ui/AddressText.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { leaveTripCard, useClosePlace } from "../ui/tripCard.ts";
import { isApproximate } from "./approximate.ts";
import { kindLabel } from "./osmLabels.ts";

/** What and where it is, in a line: "Café · Hauptstraße 5, 10115 Berlin". */
function summary(place: Place): string {
  if (isApproximate(place)) return t("importRoughAddress");
  const [lon, lat] = place.lngLat;
  const where =
    place.address ??
    (place.isPin
      ? place.namedNear
        ? t("nearbyPlace", { place: place.name })
        : `${lat.toFixed(5)}, ${lon.toFixed(5)}`
      : undefined);
  return [kindLabel(place.category), where].filter(Boolean).join(" · ");
}

/**
 * A place opened while a trip is planned, on big screens: a small card at the bottom of the map.
 * The directions stay beside it. "Details" opens the place's whole card in their place.
 */
export function TripCard() {
  const map = useMap();
  const { place: opened, pendingLabel } = useAppState();
  const dispatch = useDispatch();
  const close = useClosePlace();
  const card = useRef<HTMLElement>(null);
  const place = pendingLabel ?? opened;
  const stop = useAddStop(pendingLabel ? undefined : opened);

  // the map stays where it is, unless the card would hide the place
  const at = place?.lngLat;
  useEffect(() => {
    const rect = card.current?.getBoundingClientRect();
    if (!map || !at || !rect?.height || map.isMoving()) return;
    const { x, y } = map.project(at);
    const pin = { halfWidth: 15, height: 40 };
    if (x < rect.left - pin.halfWidth || x > rect.right + pin.halfWidth) return;
    if (y < rect.top || y - pin.height > rect.bottom) return;
    map.panBy([0, y - rect.top + 16], { duration: 300 });
  }, [map, at]);

  if (!place) return null;
  const add = () => {
    leaveTripCard();
    stop?.add();
  };
  return (
    <article
      ref={card}
      className="place-card trip-card"
      aria-label={place.name}
      aria-busy={!!pendingLabel}
    >
      <header className="place-header">
        <div className="place-icon">
          <Icon name={place.isPin ? "pin" : categoryIcon(place.category)} size={22} />
        </div>
        <div className="trip-card-text">
          <h2 tabIndex={-1}>{place.isPin ? t("droppedPin") : place.name}</h2>
          <p className="muted">
            {pendingLabel ? (
              t("loading")
            ) : (
              <AddressText text={summary(place)} country={place.country} />
            )}
          </p>
        </div>
        <button
          type="button"
          className="icon-button small"
          aria-label={t("close")}
          title={t("close")}
          onClick={close}
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      {pendingLabel ? null : (
        <div className="place-actions">
          {stop ? <AddStopButton full={stop.full} add={add} /> : null}
          <button
            type="button"
            className="action"
            onClick={() => dispatch({ type: "showDetails" })}
          >
            <span>{t("placeDetails")}</span>
          </button>
        </div>
      )}
    </article>
  );
}
