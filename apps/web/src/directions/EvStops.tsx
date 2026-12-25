import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { chargingSourcesLine, isChargingStation } from "../charging/ChargingInfo.tsx";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDecimal, formatDuration, formatPercent } from "../lib/format.ts";
import { cumulative, distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  batteryOf,
  ChargersUnavailableError,
  type ChargingStop,
  chargePlan,
  planChargingStops,
  rangeCovers,
} from "./ev.ts";
import { type CarFuel, energyEstimate } from "./fuel.ts";
import { MAX_WAYPOINTS, maxStops } from "./order.ts";
import { EV_RESERVE_PCT, EV_START_PCT, type Route, type RouteOptions } from "./valhalla.ts";

/** "≈ 6.1 l petrol · 14 kg CO₂" or "≈ 19.1 kWh" for the selected car route. */
export function EnergyLine({
  route,
  electric,
  fuel,
}: {
  route: Route;
  electric: boolean;
  fuel: CarFuel;
}) {
  const e = energyEstimate(route.maneuvers, electric, fuel);
  const label =
    fuel === "diesel" ? "energyDiesel" : fuel === "hybrid" ? "energyHybrid" : "energyPetrol";
  if (e.amount <= 0) return null;
  return (
    <p className="fact">
      <Icon name="eco" size={16} />
      <span>
        {electric
          ? t("energyKwh", { n: formatDecimal(e.amount) })
          : t(label, {
              n: formatDecimal(e.amount),
              co2: Math.round(e.co2Kg ?? 0),
            })}
      </span>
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

const STOPS_SOURCE = "owm-ev-stops";

/** The suggested stops on the map (numbered as in the list), before they are added. */
function useStopsLayer(stops: ChargingStop[] | null | undefined) {
  const map = useMap();
  useEffect(() => {
    if (!map || !stops?.length) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: stops.map((s, i) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.location.lngLat[0], s.location.lngLat[1]] },
        properties: { n: String(i + 1) },
      })),
    };
    const add = () => {
      if (map.getSource(STOPS_SOURCE)) {
        (map.getSource(STOPS_SOURCE) as GeoJSONSource).setData(data);
        return;
      }
      map.addSource(STOPS_SOURCE, { type: "geojson", data });
      map.addLayer({
        id: "owm-ev-stops-dots",
        type: "circle",
        source: STOPS_SOURCE,
        paint: {
          "circle-radius": 10,
          "circle-color": "#15803d",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "owm-ev-stops-n",
        type: "symbol",
        source: STOPS_SOURCE,
        layout: {
          "text-field": ["get", "n"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 12,
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#fff" },
      });
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      for (const id of ["owm-ev-stops-n", "owm-ev-stops-dots"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(STOPS_SOURCE)) map.removeSource(STOPS_SOURCE);
    };
  }, [map, stops]);
}

/** An electric car's charge now, and how much to keep. */
export function ChargeFields({ options }: { options: RouteOptions }) {
  const dispatch = useDispatch();
  const field = (
    label: "evStart" | "evReserve",
    key: "evStartPct" | "evReservePct",
    steps: number[],
  ) => (
    <label className="select-row">
      {t(label)}
      <select
        value={options[key]}
        onChange={(e) =>
          dispatch({ type: "setOptions", options: { [key]: Number(e.target.value) } })
        }
      >
        {steps.map((n) => (
          <option key={n} value={n}>
            {formatPercent(n)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      {field("evStart", "evStartPct", EV_START_PCT.toReversed())}
      {field("evReserve", "evReservePct", EV_RESERVE_PCT)}
    </>
  );
}

/** The charge at the destination, and whether it drops below the reserve on the way there. */
function arrival({ stops, arrive }: ReturnType<typeof chargePlan>, reservePct: number): string {
  const low = [...stops, { arrive }].some((s) => Math.round(s.arrive * 20) * 5 < reservePct);
  return `${t("evArrive", { charge: charge(arrive) })}${low ? ` ${t("evBelowReserve")}` : ""}`;
}

/** A share of the battery in steps of five: the estimate is no better than that. */
const charge = (share: number) => formatPercent(Math.round(share * 20) * 5);

/** Fast chargers to stop at when the range doesn't cover the trip; one tap adds them. */
export function EvStops({ route, options }: { route: Route; options: RouteOptions }) {
  const { formatDistance } = useDistances();
  const { waypoints } = useAppState();
  const dispatch = useDispatch();
  const [stops, setStops] = useState<ChargingStop[] | null | undefined>();
  const [unavailable, setUnavailable] = useState(false);
  const { evRangeKm, evStartPct, evReservePct } = options;
  const battery = useMemo(
    () => batteryOf({ evRangeKm, evStartPct, evReservePct }),
    [evRangeKm, evStartPct, evReservePct],
  );
  const needed = !rangeCovers(route.lengthM, battery);
  useStopsLayer(stops);
  // A leg ends at each waypoint. Use that visit even if the route passes the same
  // station twice. The planner and the estimate need the same distances.
  const points = useMemo(() => waypoints.filter((w) => w !== null), [waypoints]);
  const placed = useMemo(() => {
    if (points.length <= 2) return [];
    const cum = cumulative(route.shape);
    const arrivals = new Map(route.maneuvers.map((m) => [m.stop, cum[m.beginShapeIndex]]));
    return points.slice(1, -1).map((place, i) => ({
      place,
      alongM: arrivals.get(i + 1) ?? alongOf(route.shape, cum, place.lngLat),
    }));
  }, [points, route.shape, route.maneuvers]);

  // A dropped pin getting its address doesn't change where the car can charge.
  const chargedAt = JSON.stringify(
    placed.filter((s) => isChargingStation(s.place)).map((s) => s.alongM),
  );
  useEffect(() => {
    setStops(undefined);
    setUnavailable(false);
    if (!needed) return;
    const controller = new AbortController();
    planChargingStops(route.shape, battery, controller.signal, JSON.parse(chargedAt))
      .then((s) => setStops(s ?? null))
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        setUnavailable(err instanceof ChargersUnavailableError);
        setStops(null);
      });
    return () => controller.abort();
  }, [route.shape, battery, needed, chargedAt]);

  const covered = (
    <p className="muted ev-note">
      {t("evNoStop")} {arrival(chargePlan([], route.lengthM, battery), evReservePct)}
    </p>
  );
  if (!needed) return covered;
  if (stops === undefined) return <p className="muted ev-note">{t("evPlanning")}</p>;
  if (stops === null)
    return (
      <p className="status error ev-note">{t(unavailable ? "evUnavailable" : "evNoCharger")}</p>
    );
  const suggestions = stops.map((s, i) => ({
    alongM: s.alongM,
    suggestion: i + 1,
    place: {
      id: s.location.id,
      name: s.location.name ?? s.location.operator ?? t("charging"),
      lngLat: [s.location.lngLat[0], s.location.lngLat[1]],
      category: "amenity=charging_station",
      charger: { source: s.location.source, powerKw: s.powerKw },
      ...(s.location.address ? { address: s.location.address } : {}),
    } satisfies Place,
  }));
  const middle: { place: Place; alongM: number; suggestion?: number }[] = [
    ...placed,
    ...suggestions,
  ].sort((a, b) => a.alongM - b.alongM);
  const plan = middle.filter((s) => isChargingStation(s.place));
  if (!plan.length) return covered;
  const charging = chargePlan(
    plan.map(({ place, alongM }) => ({ alongM, powerKw: place.charger?.powerKw })),
    route.lengthM,
    battery,
  );
  const charges = charging.stops;
  const minutes = charges.map((c) => c.minutes);
  const totalMin = minutes.reduce<number>((a, b) => a + (b ?? 0), 0);
  const sources = plan.flatMap(({ place }) => (place.charger ? [place.charger.source] : []));
  const add = () => {
    dispatch({
      type: "setWaypoints",
      waypoints: [points[0] ?? null, ...middle.map((m) => m.place), points.at(-1) ?? null],
    });
  };

  return (
    <section className="ev-stops" aria-label={t("evStops")}>
      <h3>
        <Icon name="charging" size={16} /> {t("evStopsN", { n: plan.length })}
      </h3>
      {!stops.length ? <p className="muted ev-note">{t("evCovered")}</p> : null}
      <ol>
        {plan.map(({ place, alongM, suggestion }, i) => (
          <li
            key={`${place.id}:${alongM}`}
            value={suggestion}
            style={stops.length && !suggestion ? { listStyle: "none" } : undefined}
          >
            <strong>{place.name}</strong>
            <span className="muted">
              {stops.length && !suggestion ? <> · {t("evAdded")}</> : null}
              {place.charger ? (
                <>
                  {" "}
                  · <bdi>{place.charger.powerKw} kW</bdi>
                </>
              ) : null}
              {" · "}
              {t("evAfter", { distance: formatDistance(alongM) })}
              {minutes[i] !== undefined ? <> · {t("evChargeMin", { n: minutes[i] })}</> : null}
              {charges[i] ? (
                <>
                  {" "}
                  ·{" "}
                  {t("evFromTo", {
                    from: charge(charges[i].arrive),
                    to: charge(charges[i].leave),
                  })}
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {sources.length ? (
        <p className="muted small">
          <LicensedText text={chargingSourcesLine(sources)} />
        </p>
      ) : null}
      <p className="ev-total">
        {minutes.includes(undefined)
          ? t("evTimeUnknown")
          : t("evTotal", {
              drive: formatDuration(route.timeS),
              charge: formatDuration(totalMin * 60),
              total: formatDuration(route.timeS + totalMin * 60),
            })}{" "}
        {arrival(charging, evReservePct)}
      </p>
      {stops.length ? (
        <button
          type="button"
          className="action"
          disabled={middle.length + 2 > MAX_WAYPOINTS}
          title={middle.length + 2 > MAX_WAYPOINTS ? maxStops() : undefined}
          onClick={add}
        >
          <Icon name="plus" size={16} />
          <span>{t("evAddStops")}</span>
        </button>
      ) : null}
      <p className="muted small">
        {t("evAssumes", {
          start: formatPercent(evStartPct),
          reserve: formatPercent(evReservePct),
        })}
      </p>
    </section>
  );
}
