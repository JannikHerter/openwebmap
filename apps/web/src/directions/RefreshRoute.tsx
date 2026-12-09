import { useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

/**
 * The directions header's refresh button: asks for the trip again with the traffic and
 * departures of now, and from where the user is now when a stop is "my location" (that
 * position was taken when the stop was chosen and doesn't follow the user).
 */
export function RefreshRoute() {
  const { waypoints, routeStatus } = useAppState();
  const dispatch = useDispatch();
  const [locating, setLocating] = useState(false);
  if (waypoints.length < 2 || waypoints.some((w) => w === null)) return null;

  const refresh = async () => {
    if (locating) return;
    let here: LngLat | undefined;
    if (waypoints.some((w) => w?.isMyLocation)) {
      setLocating(true);
      // no position now (switched off, timed out): the trip from the old one, newly asked for
      here = await myLocationPlace().then(
        (p) => p.lngLat,
        () => undefined,
      );
      setLocating(false);
    }
    dispatch({ type: "retryRoutes", ...(here ? { here } : {}) });
  };

  const busy = locating || routeStatus === "loading";
  return (
    <button
      type="button"
      className={`icon-button refresh-route${busy ? " busy" : ""}`}
      aria-label={t("refreshRoute")}
      title={t("refreshRoute")}
      onClick={refresh}
    >
      <Icon name="refresh" />
    </button>
  );
}
