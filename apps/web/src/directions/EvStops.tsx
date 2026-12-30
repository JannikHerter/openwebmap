import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { chargingSourcesLine, isChargingStation } from "../charging/ChargingInfo.tsx";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatCount, formatDecimal, formatDuration, formatPercent } from "../lib/format.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { locale, t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { temp } from "../weather/Forecast.tsx";
import {
  type Battery,
  batteryOf,
  ChargersUnavailableError,
  type ChargingStop,
  chargeInput,
  chargePlan,
  needsCharging,
  planChargingStops,
  stoppedMinutes,
} from "./ev.ts";
import { ASSUMED_C, climbM, type Span } from "./evUse.ts";
import { energyEstimate } from "./fuel.ts";
import { TripCost } from "./TripCost.tsx";
import { energyOf } from "./tripCost.ts";
import type { TripUse } from "./useTripUse.ts";
import { EV_RESERVE_PCT, EV_START_PCT, type Route, type RouteOptions } from "./valhalla.ts";

/** "20–30", or one number when both look the same. */
function between([low, high]: Span, format: (n: number) => string): string {
  const [a, b] = [format(low), format(high)];
  return a === b ? a : `${a}–${b}`;
}

// Below a litre or a kilogram, keep one significant digit so a short drive never reads as zero.
const fraction = new Intl.NumberFormat(locale, { maximumSignificantDigits: 1 });

/** "≈ 6.1 l petrol · 14 kg CO₂" or "≈ 17–23 kWh" for the selected car route. */
export function EnergyLine({
  route,
  options,
  trip,
}: {
  route: Route;
  options: RouteOptions;
  /** An electric car's. */
  trip?: TripUse;
}) {
  const fuel = options.vehicle === "car" ? options.carFuel : "petrol";
  const label =
    fuel === "diesel" ? "energyDiesel" : fuel === "hybrid" ? "energyHybrid" : "energyPetrol";
  let text: string;
  let amount: string;
  let used: Span;
  if (trip) {
    const { kwh, fullM } = batteryOf(options);
    const inAll = (values: number[]) => ((values.at(-1) ?? 0) / fullM) * kwh;
    const most = inAll(trip.use.high);
    if (most <= 0) return null;
    used = [inAll(trip.use.low), most];
    // a tenth only counts on a short trip
    amount = between(used, (v) => formatDecimal(most < 10 ? v : Math.round(v)));
    text = t("energyKwh", { n: amount });
  } else {
    const e = energyEstimate(route.maneuvers, false, fuel);
    if (e.amount <= 0) return null;
    used = [e.amount, e.amount];
    amount = e.amount < 1 ? fraction.format(e.amount) : formatDecimal(e.amount);
    const kg = e.co2Kg ?? 0;
    text = t(label, { n: amount, co2: kg < 1 ? fraction.format(kg) : formatCount(kg) });
  }
  return (
    <div className="fact">
      <Icon name="eco" size={16} />
      <div>
        {text}
        {/* the litres are a car's: a motorcycle's money would be wrong by half */}
        {options.vehicle === "car" ? (
          <TripCost
            route={route}
            energy={trip ? "electric" : energyOf(fuel)}
            used={used}
            amount={amount}
          />
        ) : null}
      </div>
    </div>
  );
}

const PUBLISHERS = {
  dwd: "Deutscher Wetterdienst (CC BY 4.0)",
  metno: "MET Norway (CC BY 4.0)",
};

/** What the estimate knows about the trip, and what it takes for granted. */
function TripBasis({ trip: { heights, warmth, forecasts } }: { trip: TripUse }) {
  const degrees = warmth.map((w) => w.tempC);
  const range: Span = [Math.min(...degrees), Math.max(...degrees)];
  const climb = heights.length
    ? t("evClimb", { up: formatCount(Math.round(climbM(heights) / 10) * 10) })
    : t("evClimbUnknown");
  const weather = degrees.length
    ? t("evTemp", { temp: between(range, temp) })
    : t("evTempAssumed", { temp: temp(ASSUMED_C) });
  return (
    <p className="muted small">
      {t("evBasis", { climb, temp: weather })}
      {forecasts.length ? (
        <>
          {" "}
          <LicensedText
            text={t("evForecast", { sources: forecasts.map((s) => PUBLISHERS[s]).join(" · ") })}
          />
        </>
      ) : null}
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

/** A share of the battery in steps of five: the estimate is no better than that. */
const fives = (share: number) => Math.round(share * 20) * 5;
const charge = (share: number) => formatPercent(fives(share));
/** "10–20%", with the sign where the language has it. */
const charges = (shares: Span) =>
  charge(shares[1]).replace(
    formatCount(fives(shares[1])),
    between(shares, (share) => formatCount(fives(share))),
  );
/** "20–35 min", "1 h 5 min – 1 h 20 min" */
function durations([low, high]: Span): string {
  const most = formatDuration(high * 60);
  if (low === high) return most;
  return high < 60 ? `${low}–${most}` : `${formatDuration(low * 60)} – ${most}`;
}

/** The charge at the destination, and whether it can drop below the reserve on the way there. */
function arrival({ stops, arrive }: ReturnType<typeof chargePlan>, reservePct: number): string {
  const low = [...stops, { arrive }].some((s) => fives(s.arrive[0]) < reservePct);
  return `${t("evArrive", { charge: charges(arrive) })}${low ? ` ${t("evBelowReserve")}` : ""}`;
}

// A leg ends at each waypoint. Use that visit even if the route passes the same
// station twice. The planner and guidance need the same distances.
function placedStops(points: Place[], route: Route, cum: number[]) {
  if (points.length <= 2) return [];
  const arrivals = new Map(route.maneuvers.map((m) => [m.stop, cum[m.beginShapeIndex]]));
  return points.slice(1, -1).map((place, i) => ({
    place,
    alongM: arrivals.get(i + 1) ?? alongOf(route.shape, cum, place.lngLat),
  }));
}

/** At Start, use only stops on the selected route. A reroute doesn't know the battery left. */
export function chargingVisits(
  waypoints: Array<Place | null>,
  route: Route,
  options: RouteOptions,
  { use }: TripUse,
) {
  const battery = batteryOf(options);
  if (!needsCharging(use, battery) || !waypoints.some((w) => w?.charger)) return;
  const plan = placedStops(
    waypoints.filter((w) => w !== null),
    route,
    use.cum,
  ).filter((s) => isChargingStation(s.place));
  const charging = chargePlan(plan.map(chargeInput), use, battery);
  const visits = new Map<Place, { stayMin: number }>();
  for (const [i, { place }] of plan.entries()) {
    const minutes = charging.stops[i]?.minutes;
    if (!minutes || place.visit?.stayMin !== undefined) continue;
    // One time for the clock, as on Android. A stay the driver set covers charging.
    const stayMin = Math.floor((minutes[0] + minutes[1]) / 2);
    if (stayMin) visits.set(place, { ...place.visit, stayMin });
  }
  return visits.size ? visits : undefined;
}

/** Fast chargers to stop at when the range doesn't cover the trip; one tap adds them. */
export function EvStops({
  route,
  options,
  trip,
  departure,
}: {
  route: Route;
  options: RouteOptions;
  trip: TripUse;
  departure: number | undefined;
}) {
  const { formatDistance } = useDistances();
  const { waypoints, transitTime } = useAppState();
  const dispatch = useDispatch();
  const [stops, setStops] = useState<ChargingStop[] | null | undefined>();
  const [unavailable, setUnavailable] = useState(false);
  const { evStartPct, evReservePct } = options;
  // another option doesn't change where the car can charge
  const batteryKey = JSON.stringify(batteryOf(options));
  const battery = useMemo(() => JSON.parse(batteryKey) as Battery, [batteryKey]);
  const { use, ready } = trip;
  const needed = needsCharging(use, battery);
  useStopsLayer(stops);
  const points = useMemo(() => waypoints.filter((w) => w !== null), [waypoints]);
  const placed = useMemo(() => placedStops(points, route, use.cum), [points, route, use.cum]);

  // A dropped pin getting its address doesn't change where the car can charge.
  const chargedAt = JSON.stringify(
    placed.filter((s) => isChargingStation(s.place)).map((s) => s.alongM),
  );
  useEffect(() => {
    setStops(undefined);
    setUnavailable(false);
    // (one plan with all that is known, not a first one that moves when the weather arrives)
    if (!needed || !ready) return;
    const controller = new AbortController();
    planChargingStops(route.shape, use, battery, controller.signal, JSON.parse(chargedAt))
      .then((s) => setStops(s ?? null))
      .catch((err: unknown) => {
        if ((err as Error).name === "AbortError") return;
        setUnavailable(err instanceof ChargersUnavailableError);
        setStops(null);
      });
    return () => controller.abort();
  }, [route.shape, use, ready, battery, needed, chargedAt]);

  const covered = (
    <>
      <p className="muted ev-note">
        {t("evNoStop")} {arrival(chargePlan([], use, battery), evReservePct)}
      </p>
      <TripBasis trip={trip} />
    </>
  );
  if (ready && !needed) return covered;
  if (!ready || stops === undefined) return <p className="muted ev-note">{t("evPlanning")}</p>;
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
  const charging = chargePlan(plan.map(chargeInput), use, battery);
  const unknown = charging.stops.some((c) => !c.minutes);
  const staysFit = charging.stops.every(
    (c, i) => !c.extraMin && (c.minutes || !plan[i]?.place.visit?.stayMin),
  );
  const minutes = new Map(plan.map((stop, i) => [stop, charging.stops[i]?.minutes]));
  const totalMin = stoppedMinutes(
    middle.map((stop) => ({
      visit: stop.place.visit,
      minutes: minutes.get(stop),
      suggested: !!stop.suggestion,
    })),
    route.legTimesS,
    transitTime,
    departure,
  );
  const driveMin = Math.round(route.timeS / 60);
  const duration =
    totalMin &&
    t(placed.some(({ place }) => place.visit) ? "evTotalStays" : "evTotal", {
      drive: formatDuration(route.timeS),
      charge: durations(totalMin),
      total: durations([driveMin + totalMin[0], driveMin + totalMin[1]]),
    });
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
      {!stops.length && staysFit ? <p className="muted ev-note">{t("evCovered")}</p> : null}
      <ol>
        {plan.map(({ place, alongM, suggestion }, i) => {
          const at = charging.stops[i];
          return (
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
                {at?.minutes ? (
                  <> · {t("evChargeMin", { n: between(at.minutes, formatCount) })}</>
                ) : null}
                {at && (at.minutes || !place.visit?.stayMin) ? (
                  <>
                    {" "}
                    ·{" "}
                    {t("evFromTo", {
                      from: charges(at.arrive),
                      to: charges([at.leave, at.leaveHigh ?? at.leave]),
                    })}
                  </>
                ) : null}
              </span>
              {at?.extraMin ? (
                <p className="status error">{t("evStayShort", { n: formatCount(at.extraMin) })}</p>
              ) : !at?.minutes && place.visit?.stayMin ? (
                <p className="status error">{t("evStayUnknown")}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {sources.length ? (
        <p className="muted small">
          <LicensedText text={chargingSourcesLine(sources)} />
        </p>
      ) : null}
      {unknown ? (
        <p className="ev-total">
          {t("evTimeUnknown")} {staysFit ? arrival(charging, evReservePct) : null}
        </p>
      ) : staysFit ? (
        <p className="ev-total">
          {duration ? `${duration} ` : null}
          {arrival(charging, evReservePct)}
        </p>
      ) : null}
      {stops.length ? (
        <button type="button" className="action" onClick={add}>
          <Icon name="plus" size={16} />
          <span>{t("evAddStops")}</span>
        </button>
      ) : null}
      {staysFit ? (
        <p className="muted small">
          {t("evAssumes", {
            start: formatPercent(evStartPct),
            reserve: formatPercent(evReservePct),
          })}
        </p>
      ) : null}
      <TripBasis trip={trip} />
    </section>
  );
}
