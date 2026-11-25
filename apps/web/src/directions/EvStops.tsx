import { useEffect, useState } from "react";
import { formatDecimal, formatDistance } from "../lib/format.ts";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { type ChargingStop, planChargingStops } from "./ev.ts";
import { energyEstimate } from "./fuel.ts";
import type { Route } from "./valhalla.ts";

/** "≈ 6.1 l petrol · 14 kg CO₂" or "≈ 19 kWh" for the selected car route. */
export function EnergyLine({ route, electric }: { route: Route; electric: boolean }) {
  const e = energyEstimate(route.maneuvers, electric);
  if (e.amount <= 0) return null;
  return (
    <p className="muted energy-line">
      <Icon name="eco" size={16} />{" "}
      {electric
        ? t("energyKwh", { n: Math.round(e.amount) })
        : t("energyPetrol", {
            n: formatDecimal(e.amount),
            co2: Math.round(e.co2Kg ?? 0),
          })}
    </p>
  );
}

/** Where along the route each waypoint sits, to put charging stops between them in order. */
function alongOf(shape: LngLat[], cum: number[], at: LngLat): number {
  let best = 0;
  let bestD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < shape.length; i += 1) {
    const d = distanceM(shape[i] as LngLat, at);
    if (d < bestD) {
      bestD = d;
      best = cum[i] ?? 0;
    }
  }
  return best;
}

/** Fast chargers to stop at when the range doesn't cover the trip; one tap adds them. */
export function EvStops({ route, rangeKm }: { route: Route; rangeKm: number }) {
  const { waypoints } = useAppState();
  const dispatch = useDispatch();
  const [stops, setStops] = useState<ChargingStop[] | null | undefined>();
  const needed = route.lengthM > rangeKm * 1000 * 0.8;

  useEffect(() => {
    setStops(undefined);
    if (!needed) return;
    const controller = new AbortController();
    planChargingStops(route.shape, rangeKm, controller.signal)
      .then((s) => setStops(s ?? null))
      .catch(() => setStops(null));
    return () => controller.abort();
  }, [route, rangeKm, needed]);

  if (!needed) return <p className="muted ev-note">{t("evNoStop")}</p>;
  if (stops === undefined) return <p className="muted ev-note">{t("evPlanning")}</p>;
  if (stops === null) return <p className="status error ev-note">{t("evNoCharger")}</p>;

  const add = () => {
    const cum = cumulative(route.shape);
    const placed = waypoints.flatMap((w, i) =>
      w ? [{ place: w, along: i === 0 ? 0 : alongOf(route.shape, cum, w.lngLat) }] : [],
    );
    const chargers: Array<{ place: Place; along: number }> = stops.map((s) => ({
      along: s.alongM,
      place: {
        id: s.location.id,
        name: s.location.name ?? s.location.operator ?? t("charging"),
        lngLat: [s.location.lngLat[0], s.location.lngLat[1]],
        category: "amenity=charging_station",
        ...(s.location.address ? { address: s.location.address } : {}),
      },
    }));
    const first = placed[0];
    const rest = [...placed.slice(1), ...chargers].sort((a, b) => a.along - b.along);
    // the destination stays last
    const last = placed[placed.length - 1];
    const middle = rest.filter((r) => r !== last);
    dispatch({
      type: "setWaypoints",
      waypoints: [first?.place ?? null, ...middle.map((m) => m.place), last?.place ?? null],
    });
  };

  return (
    <section className="ev-stops" aria-label={t("evStops")}>
      <h3>
        <Icon name="charging" size={16} /> {t("evStopsN", { n: stops.length })}
      </h3>
      <ol>
        {stops.map((s) => (
          <li key={s.location.id}>
            <strong>{s.location.name ?? s.location.operator ?? t("charging")}</strong>
            <span className="muted">
              {" · "}
              {s.powerKw} kW · {t("evAfter", { distance: formatDistance(s.alongM) })}
            </span>
          </li>
        ))}
      </ol>
      <button type="button" className="action" onClick={add}>
        <Icon name="plus" size={16} />
        <span>{t("evAddStops")}</span>
      </button>
      <p className="muted small">{t("evNote")}</p>
    </section>
  );
}
