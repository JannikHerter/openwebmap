import { useEffect, useState } from "react";
import { formatDecimal, formatDistance, formatDuration } from "../lib/format.ts";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  ChargersUnavailableError,
  type ChargingStop,
  chargingMinutes,
  planChargingStops,
} from "./ev.ts";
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
  const [unavailable, setUnavailable] = useState(false);
  const needed = route.lengthM > rangeKm * 1000 * 0.8;
  // charging stations already among the stops (added from here before, or by hand)
  const chargedKey = waypoints
    .slice(1, -1)
    .filter((w) => w?.category === "amenity=charging_station")
    .map((w) => w?.lngLat.join(","))
    .join(";");

  useEffect(() => {
    setStops(undefined);
    setUnavailable(false);
    if (!needed) return;
    const controller = new AbortController();
    const cum = cumulative(route.shape);
    const chargedAt = chargedKey
      ? chargedKey
          .split(";")
          .map((p) => alongOf(route.shape, cum, p.split(",").map(Number) as LngLat))
      : [];
    planChargingStops(route.shape, rangeKm, controller.signal, chargedAt)
      .then((s) => setStops(s ?? null))
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        setUnavailable(err instanceof ChargersUnavailableError);
        setStops(null);
      });
    return () => controller.abort();
  }, [route, rangeKm, needed, chargedKey]);

  if (!needed) return <p className="muted ev-note">{t("evNoStop")}</p>;
  if (stops === undefined) return <p className="muted ev-note">{t("evPlanning")}</p>;
  if (stops === null)
    return (
      <p className="status error ev-note">{t(unavailable ? "evUnavailable" : "evNoCharger")}</p>
    );
  if (!stops.length) return <p className="muted ev-note">{t("evCovered")}</p>;
  const minutes = chargingMinutes(stops);
  const totalMin = minutes.reduce((a, b) => a + b, 0);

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
        {stops.map((s, i) => (
          <li key={s.location.id}>
            <strong>{s.location.name ?? s.location.operator ?? t("charging")}</strong>
            <span className="muted">
              {" · "}
              {s.powerKw} kW · {t("evAfter", { distance: formatDistance(s.alongM) })} ·{" "}
              {t("evChargeMin", { n: minutes[i] ?? 0 })}
            </span>
          </li>
        ))}
      </ol>
      <p className="ev-total">
        {t("evTotal", {
          charge: formatDuration(totalMin * 60),
          total: formatDuration(route.timeS + totalMin * 60),
        })}
      </p>
      <button type="button" className="action" onClick={add}>
        <Icon name="plus" size={16} />
        <span>{t("evAddStops")}</span>
      </button>
      <p className="muted small">{t("evNote")}</p>
    </section>
  );
}
