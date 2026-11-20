import { useEffect } from "react";
import type { LngLat } from "../lib/geo.ts";
import { storeRouteOptions, useAppState, useDispatch } from "../state.tsx";
import { fetchRoutes, RoutingError } from "./valhalla.ts";

/** Fetches routes whenever waypoints, mode or options change. Renders nothing. */
export function RouteController() {
  const { waypoints, mode, options, view } = useAppState();
  const dispatch = useDispatch();
  const active = view === "directions" || view === "navigating";
  const points = waypoints.filter((w) => w !== null).map((w) => w.lngLat);
  const complete = waypoints.every((w) => w !== null) && points.length >= 2;
  const key = JSON.stringify([points, mode, options]);

  // remember vehicle, bike type, avoid options … on this device
  useEffect(() => storeRouteOptions(options), [options]);

  useEffect(() => {
    if (!active || !complete) return;
    const controller = new AbortController();
    dispatch({ type: "routesLoading" });
    const [pts, m, opts] = JSON.parse(key) as [LngLat[], typeof mode, typeof options];
    fetchRoutes(pts, m, opts, controller.signal)
      .then((routes) => dispatch({ type: "routesLoaded", routes }))
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        dispatch({ type: "routesFailed", noRoute: err instanceof RoutingError && err.noRoute });
      });
    return () => controller.abort();
  }, [active, complete, key, dispatch]);

  return null;
}
