import type { ForecastResponse } from "@openwebmap/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { FORECAST_SOURCES } from "../weather/Forecast.tsx";
import { forecastPoints, type Height, tempAt, tripUse, type Use, type Warmth } from "./evUse.ts";
import type { Route } from "./valhalla.ts";

export interface TripUse {
  use: Use;
  /** Heights and weather have answered, or won't: before that `use` is of a flat road at 10°. */
  ready: boolean;
  /** Empty: not known. */
  heights: Height[];
  warmth: Warmth[];
  /** Whose forecasts `warmth` is from. */
  forecasts: ForecastResponse["source"][];
}

interface Weather {
  shape: LngLat[];
  warmth: Warmth[];
  forecasts: ForecastResponse["source"][];
}

async function weatherAlong(route: Route, signal: AbortSignal): Promise<Omit<Weather, "shape">> {
  const points = await Promise.all(
    forecastPoints(route, route.departAt ?? Date.now()).map(async ({ lngLat, alongM, time }) => {
      const [lon, lat] = lngLat.map((n) => n.toFixed(2));
      const forecast = await fetch(
        `/api/places/v1/forecast?lat=${lat}&lon=${lon}${FORECAST_SOURCES}`,
        { signal: withTimeout(signal) },
      )
        .then((r) => (r.ok ? (r.json() as Promise<ForecastResponse>) : undefined))
        .catch(() => undefined);
      const tempC = forecast && tempAt(forecast, time);
      return tempC === undefined ? [] : [{ alongM, tempC, source: forecast?.source ?? "dwd" }];
    }),
  );
  const known = points.flat();
  return { warmth: known, forecasts: [...new Set(known.map((p) => p.source))] };
}

/**
 * What the electric car uses on the selected route. The heights come from the request for the
 * route's road types (`onHeights` for its chart), so the router isn't asked for more.
 */
export function useTripUse(route: Route | undefined) {
  const [traced, setTraced] = useState<{ shape: LngLat[]; heights: Height[] }>();
  const [weather, setWeather] = useState<Weather>();
  const onHeights = useCallback(
    (shape: LngLat[], heights: Height[]) => setTraced({ shape, heights }),
    [],
  );
  // The labels and the time without traffic come later, on a new object of the same route:
  // they must not start the plan again.
  const { shape, maneuvers, lengthM = 0, timeS = 0, departAt } = route ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: the line and the time are the trip
  useEffect(() => {
    if (!route) return;
    const controller = new AbortController();
    void weatherAlong(route, controller.signal).then((w) => {
      if (!controller.signal.aborted) setWeather({ shape: route.shape, ...w });
    });
    return () => controller.abort();
  }, [shape, departAt]);
  const trip = useMemo((): TripUse | undefined => {
    if (!shape || !maneuvers) return undefined;
    const heights = traced?.shape === shape ? traced.heights : undefined;
    const known = weather?.shape === shape ? weather : undefined;
    return {
      use: tripUse({ shape, maneuvers, lengthM, timeS }, heights, known?.warmth),
      ready: !!heights && !!known,
      heights: heights ?? [],
      warmth: known?.warmth ?? [],
      forecasts: known?.forecasts ?? [],
    };
  }, [shape, maneuvers, lengthM, timeS, traced, weather]);
  return { trip, onHeights };
}
