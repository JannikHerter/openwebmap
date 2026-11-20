import { useEffect } from "react";
import type { LngLat } from "../lib/geo.ts";
import { storeRouteOptions, type TransitTime, useAppState, useDispatch } from "../state.tsx";
import { planTransit, TransitError } from "../transit/motis.ts";
import { fetchRoutes, type RouteOptions, RoutingError } from "./valhalla.ts";

/** Fetches routes whenever waypoints, mode or options change. Renders nothing. */
export function RouteController() {
  const { waypoints, mode, options, view, transitTime } = useAppState();
  const dispatch = useDispatch();
  const active = view === "directions" || view === "navigating";
  const points = waypoints.filter((w) => w !== null).map((w) => w.lngLat);
  const complete = waypoints.every((w) => w !== null) && points.length >= 2;
  // public transport depends on the time, not on the street routing options
  const key = JSON.stringify([points, mode, mode === "transit" ? transitTime : options]);

  // remember vehicle, bike type, avoid options … on this device
  useEffect(() => storeRouteOptions(options), [options]);

  useEffect(() => {
    if (!active || !complete) return;
    const controller = new AbortController();
    dispatch({ type: "routesLoading" });
    const failed = (err: unknown) => {
      if ((err as Error).name === "AbortError") return;
      dispatch({
        type: "routesFailed",
        noRoute: (err instanceof RoutingError || err instanceof TransitError) && err.noRoute,
      });
    };
    const [pts, m, extra] = JSON.parse(key) as [LngLat[], typeof mode, unknown];
    if (m === "transit") {
      const { time, arriveBy } = extra as TransitTime;
      // MOTIS plans start → destination; intermediate stops are ignored for transit
      planTransit(
        {
          from: pts[0] as LngLat,
          to: pts[pts.length - 1] as LngLat,
          arriveBy,
          ...(time !== undefined ? { time } : {}),
        },
        controller.signal,
      )
        .then((plan) =>
          dispatch({
            type: "itinerariesLoaded",
            itineraries: plan.itineraries,
            cursors: { earlier: plan.earlierCursor, later: plan.laterCursor },
          }),
        )
        .catch(failed);
    } else {
      fetchRoutes(pts, m, extra as RouteOptions, controller.signal)
        .then((routes) => dispatch({ type: "routesLoaded", routes }))
        .catch(failed);
    }
    return () => controller.abort();
  }, [active, complete, key, dispatch]);

  return null;
}
