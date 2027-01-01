import { useEffect, useState } from "react";
import type { RouteOptions, StreetMode } from "../directions/travelOptions.ts";
import { fetchPlaceDuration } from "../directions/valhalla.ts";
import { formatDuration } from "../lib/format.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { usablePosition } from "../nav/gps.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

const vehicleLabel = {
  car: "car",
  motorcycle: "vehicleMotorcycle",
  truck: "vehicleTruckShort",
  scooter: "vehicleScooterShort",
} as const;

type Estimate = "loading" | "gpsUnavailable" | "routeError" | number;

/** Only a tap shares the origin. Later fixes can invalidate the time, never start another trip. */
export function PlaceTime({ to: [lon, lat] }: { to: LngLat }) {
  const { mode: selected, options } = useAppState();
  const mode = selected === "transit" ? "auto" : selected;
  const icon = mode === "auto" ? "car" : mode === "bicycle" ? "bike" : "walk";
  const name = t(mode === "auto" ? vehicleLabel[options.vehicle] : icon);
  // Going back can restore the same place with different routing settings. A new
  // request still needs a tap, even if a time was showing for the previous settings.
  const [trip, setTrip] = useState<{ mode: StreetMode; options: RouteOptions; value: Estimate }>();
  const estimate = trip?.mode === mode && trip.options === options ? trip.value : undefined;
  const active = estimate === "loading" || typeof estimate === "number";

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = (error?: "gpsUnavailable" | "routeError") => {
      controller.abort();
      setTrip(error ? { mode, options, value: error } : undefined);
    };
    const hide = () => stop();
    document.addEventListener("visibilitychange", hide);
    let origin: LngLat | undefined;
    // As in routePosition, let the browser wait for permission before timing out.
    const timeout = 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitForBetter = () => {
      if (!origin) timer ??= setTimeout(() => stop("gpsUnavailable"), timeout);
    };
    const watch = navigator.geolocation.watchPosition(
      ({ coords, timestamp }) => {
        const age = Date.now() - timestamp;
        if (signal.aborted) return;
        if (!usablePosition(coords.accuracy, age)) return waitForBetter();
        const here: LngLat = [coords.longitude, coords.latitude];
        if (origin) {
          if (distanceM(origin, here) > 100) hide();
          return;
        }
        origin = here;
        clearTimeout(timer);
        timer = setTimeout(hide, 60_000 - age);
        fetchPlaceDuration(here, [lon, lat], mode, options, signal)
          .catch(() => null)
          .then((seconds) => {
            if (signal.aborted) return;
            if (seconds === null) stop("routeError");
            else setTrip({ mode, options, value: seconds });
          });
      },
      (error) => {
        if (signal.aborted) return;
        if (error.code === error.POSITION_UNAVAILABLE) waitForBetter();
        else if (error.code === error.PERMISSION_DENIED || !origin) stop("gpsUnavailable");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
      navigator.geolocation.clearWatch(watch);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [active, lon, lat, mode, options]);

  if (!navigator.geolocation) return null;
  return (
    <div className="place-time" role="status">
      <button
        type="button"
        className="link-button"
        aria-disabled={active}
        onClick={() => !active && setTrip({ mode, options, value: "loading" })}
      >
        <Icon name={icon} size={18} />
        {typeof estimate === "number" ? (
          <strong>
            {name} · {formatDuration(estimate)}
          </strong>
        ) : estimate === "loading" ? (
          t("loading")
        ) : (
          `${t("placeTime")} · ${name}`
        )}
      </button>
      {estimate === "gpsUnavailable" || estimate === "routeError" ? t(estimate) : null}
    </div>
  );
}
