import { useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

/**
 * Asks for the trip again with the traffic and departures of now, and from where the user is
 * now when a stop is "my location" (that position was taken when the stop was chosen and
 * doesn't follow the user). For the refresh button and "Try again" after a failure.
 */
export function useRefreshRoute(): { refresh: () => Promise<void>; locating: boolean } {
  const { waypoints } = useAppState();
  const dispatch = useDispatch();
  const [locating, setLocating] = useState(false);
  const refresh = async () => {
    if (locating) return;
    let here: LngLat | undefined;
    if (waypoints.some((w) => w?.isMyLocation)) {
      setLocating(true);
      // a position of now, not one the browser has from earlier (in a car, half a minute is
      // several hundred metres). None (switched off, timed out): the trip from the old one
      here = await myLocationPlace().then(
        (p) => p.lngLat,
        () => undefined,
      );
      setLocating(false);
    }
    dispatch({ type: "retryRoutes", ...(here ? { here } : {}) });
  };
  return { refresh, locating };
}

/** The directions header's refresh button (see `useRefreshRoute`). */
export function RefreshRoute() {
  const { waypoints, routeStatus, rentals } = useAppState();
  const { refresh, locating } = useRefreshRoute();
  if (waypoints.length < 2 || waypoints.some((w) => w === null)) return null;
  const busy = locating || (rentals?.status ?? routeStatus) === "loading";
  return (
    <button
      type="button"
      className={`icon-button refresh-route${busy ? " busy" : ""}`}
      aria-label={t("refreshRoute")}
      title={t("refreshRoute")}
      aria-busy={busy}
      onClick={refresh}
    >
      <Icon name="refresh" />
    </button>
  );
}
