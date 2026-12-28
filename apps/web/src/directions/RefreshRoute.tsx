import { useState } from "react";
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
    if (!waypoints.some((w) => w?.isMyLocation)) {
      dispatch({ type: "retryRoutes" });
      return;
    }
    setLocating(true);
    const position = await myLocationPlace().then(
      (p) => ({ here: p.lngLat }),
      // The accuracy deadline throws an ordinary Error, without a geolocation code.
      (error: GeolocationPositionError | Error) => {
        const denied = "code" in error && error.code === error.PERMISSION_DENIED;
        return { locationError: denied ? "denied" : "unavailable" } as const;
      },
    );
    setLocating(false);
    dispatch({ type: "retryRoutes", ...position });
  };
  return { refresh, locating };
}

/** The directions header's refresh button (see `useRefreshRoute`). */
export function RefreshRoute() {
  const { waypoints, routeStatus, rentals } = useAppState();
  const { refresh, locating } = useRefreshRoute();
  if (waypoints.length < 2 || waypoints.some((w) => w === null)) return null;
  const busy = locating || (rentals?.status ?? routeStatus) === "loading";
  const error = waypoints.find((w) => w?.locationRefreshError)?.locationRefreshError;
  return (
    <>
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
      {error ? (
        <div className="location-fallback small" role="alert">
          {t(error === "denied" ? "routeLocationDenied" : "routeLocationUnavailable")}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {t("retryLocation")}
          </button>
        </div>
      ) : null}
    </>
  );
}
