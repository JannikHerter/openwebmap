import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import { tripKey, tripShown, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

const Refresh = createContext({ refresh: async () => {}, locating: false });
export const useRefreshRoute = () => useContext(Refresh);

/**
 * Asks for the trip again with the traffic and departures of now, and from where the user is
 * now when a stop is "my location" (that position was taken when the stop was chosen and
 * doesn't follow the user). Keep the request above the panel: on phones a place card
 * replaces the directions while the trip stays active.
 */
export function RefreshRouteProvider({ children }: { children: React.ReactNode }) {
  const state = useAppState();
  const dispatch = useDispatch();
  const [locating, setLocating] = useState(false);
  const trip =
    tripShown(state) && state.waypoints.some((w) => w?.isMyLocation) ? tripKey(state) : undefined;
  const preview = !!state.rentals;
  const request = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new trip or rental preview invalidates the pending fix
  useLayoutEffect(() => {
    request.current++;
    setLocating(false);
  }, [trip, preview]);

  const refresh = async () => {
    if (locating) return;
    if (trip === undefined) {
      dispatch({ type: "retryRoutes" });
      return;
    }
    const id = request.current;
    setLocating(true);
    const position = await myLocationPlace().then(
      (p) => ({ here: p.lngLat }),
      // The accuracy deadline throws an ordinary Error, without a geolocation code.
      (error: GeolocationPositionError | Error) => {
        const denied = "code" in error && error.code === error.PERMISSION_DENIED;
        return { locationError: denied ? "denied" : "unavailable" } as const;
      },
    );
    if (id !== request.current) return;
    setLocating(false);
    dispatch({ type: "retryRoutes", ...position });
  };
  return <Refresh.Provider value={{ refresh, locating }}>{children}</Refresh.Provider>;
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
