import type { TrafficEvent } from "@openwebmap/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { RouteZones } from "../lez/RouteZones.tsx";
import { formatDateTime, formatDistance, formatDuration, formatTime } from "../lib/format.ts";
import { language, type MessageKey, t } from "../lib/i18n.ts";
import { countryAt, inCountries } from "../lib/region.ts";
import { useStored } from "../lib/storage.ts";
import { LiveShare } from "../live/LiveShare.tsx";
import { withOneLanguage } from "../nav/wording.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { activeTrack, type TransitTime, useAppState, useDispatch } from "../state.tsx";
import { fetchSources } from "../traffic/api.ts";
import { eventTitle } from "../traffic/labels.ts";
import { useRouteIncidents } from "../traffic/useRouteIncidents.ts";
import { outsideTransitCoverage } from "../transit/coverage.ts";
import { planTransit } from "../transit/motis.ts";
import { TransitOptions, TransitResults, TransitTimeForm } from "../transit/TransitPanel.tsx";
import { TripTools } from "../trip/TripTools.tsx";
import { Icon } from "../ui/Icon.tsx";
import { samplesAlong, WeatherWarnings } from "../weather/WeatherWarnings.tsx";
import { AlongRoute } from "./AlongRoute.tsx";
import { ElevationChart } from "./ElevationChart.tsx";
import { EnergyLine, EvStops } from "./EvStops.tsx";
import { maneuverIcon } from "./maneuvers.ts";
import { RoadBreakdownChart } from "./RoadBreakdown.tsx";
import { RouteActions } from "./RouteActions.tsx";
import {
  type BikeType,
  fetchModeDurations,
  hasSteps,
  optimizeStopOrder,
  type Route,
  type RouteOptions,
  type StreetMode,
  type TravelMode,
  type Vehicle,
} from "./valhalla.ts";

/** The quickest of a list of connections (seconds), if any. */
const shortest = (list: Array<{ durationS: number }>) =>
  list.length ? Math.min(...list.map((i) => i.durationS)) : undefined;

const VEHICLES: Array<{ id: Vehicle; label: MessageKey }> = [
  { id: "car", label: "vehicleCar" },
  { id: "motorcycle", label: "vehicleMotorcycle" },
  { id: "scooter", label: "vehicleScooter" },
  { id: "truck", label: "vehicleTruck" },
];

const BIKES: Array<{ id: BikeType; label: MessageKey }> = [
  { id: "city", label: "bikeCity" },
  { id: "road", label: "bikeRoad" },
  { id: "mountain", label: "bikeMountain" },
  { id: "ebike", label: "bikeEbike" },
];

/** Short description of the active profile for the collapsed options ("E-bike"). */
function profileLabel(mode: StreetMode, options: RouteOptions): string | undefined {
  if (mode === "auto" && options.vehicle !== "car")
    return t(VEHICLES.find((v) => v.id === options.vehicle)?.label ?? "vehicleCar");
  if (mode === "bicycle" && options.bikeType !== "city")
    return t(BIKES.find((b) => b.id === options.bikeType)?.label ?? "bikeCity");
  if (mode === "pedestrian" && options.wheelchair) return t("wheelchairRoute");
  return undefined;
}

function RouteOptionsForm({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  const dispatch = useDispatch();
  const set = (o: Partial<RouteOptions>) => dispatch({ type: "setOptions", options: o });
  const avoid: Array<"avoidTolls" | "avoidHighways" | "avoidFerries"> =
    mode !== "auto"
      ? ["avoidFerries"]
      : options.vehicle === "scooter"
        ? ["avoidTolls", "avoidFerries"]
        : ["avoidTolls", "avoidHighways", "avoidFerries"];
  const profile = profileLabel(mode, options);
  return (
    <details className="route-options">
      <summary>
        {t("options")}
        {profile ? <span className="muted"> · {profile}</span> : null}
      </summary>
      {mode === "auto" ? (
        <label className="select-row">
          {t("vehicle")}
          <select
            value={options.vehicle}
            onChange={(e) => set({ vehicle: e.target.value as Vehicle })}
          >
            {VEHICLES.map((v) => (
              <option key={v.id} value={v.id}>
                {t(v.label)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {mode === "auto" && options.vehicle === "car" ? (
        <label className="select-row">
          {t("evRange")}
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={1000}
            step={10}
            placeholder={t("evRangeNone")}
            value={options.evRangeKm || ""}
            onChange={(e) => {
              const v = Number(e.target.value);
              set({ evRangeKm: Number.isFinite(v) && v >= 50 ? Math.min(1000, v) : 0 });
            }}
          />
        </label>
      ) : null}
      {mode === "auto" && options.vehicle !== "truck" ? (
        <label>
          <input
            type="checkbox"
            checked={options.eco}
            onChange={(e) => set({ eco: e.target.checked })}
          />
          {t("ecoRoute")}
        </label>
      ) : null}
      {mode === "auto" && options.vehicle === "truck" ? (
        <div className="truck-dimensions">
          <label>
            {t("truckHeight")}
            <input
              type="number"
              inputMode="decimal"
              min={1.5}
              max={5}
              step={0.1}
              value={options.truckHeightM}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) set({ truckHeightM: v });
              }}
            />
          </label>
          <label>
            {t("truckWeight")}
            <input
              type="number"
              inputMode="decimal"
              min={2}
              max={60}
              step={0.5}
              value={options.truckWeightT}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) set({ truckWeightT: v });
              }}
            />
          </label>
        </div>
      ) : null}
      {mode === "bicycle" ? (
        <label className="select-row">
          {t("bikeType")}
          <select
            value={options.bikeType}
            onChange={(e) => set({ bikeType: e.target.value as BikeType })}
          >
            {BIKES.map((b) => (
              <option key={b.id} value={b.id}>
                {t(b.label)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {mode === "pedestrian" ? (
        <label>
          <input
            type="checkbox"
            checked={options.wheelchair}
            onChange={(e) => set({ wheelchair: e.target.checked })}
          />
          {t("wheelchairRoute")}
        </label>
      ) : null}
      {avoid.map((key) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={options[key]}
            onChange={(e) => set({ [key]: e.target.checked })}
          />
          {t(key)}
        </label>
      ))}
    </details>
  );
}

/** "Optimise stop order" for trips with at least two intermediate stops. */
function OptimizeStops() {
  const { waypoints, mode, options } = useAppState();
  const dispatch = useDispatch();
  const [status, setStatus] = useState<"idle" | "busy" | "failed">("idle");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the trip changes
  useEffect(() => setStatus("idle"), [waypoints, mode]);
  if (mode === "transit" || waypoints.length < 4 || !waypoints.every(Boolean)) return null;
  const places = waypoints as Place[];
  const run = () => {
    setStatus("busy");
    optimizeStopOrder(
      places.map((p) => p.lngLat),
      mode,
      options,
    )
      .then((order) => {
        setStatus("idle");
        const reordered = order.map((i) => places[i] ?? null);
        if (order.some((i, n) => i !== n)) dispatch({ type: "setWaypoints", waypoints: reordered });
      })
      .catch(() => setStatus("failed"));
  };
  return (
    <>
      <button type="button" className="link-button" disabled={status === "busy"} onClick={run}>
        <Icon name="directions" size={16} />{" "}
        {status === "busy" ? t("optimizing") : t("optimizeStops")}
      </button>
      {status === "failed" ? <p className="status error">{t("optimizeFailed")}</p> : null}
    </>
  );
}

const MODES: Array<{
  mode: TravelMode;
  icon: string;
  label: "car" | "bike" | "walk" | "transit";
}> = [
  { mode: "auto", icon: "car", label: "car" },
  { mode: "transit", icon: "transit", label: "transit" },
  { mode: "bicycle", icon: "bike", label: "bike" },
  { mode: "pedestrian", icon: "walk", label: "walk" },
];

/** Countries with a working live traffic feed (from the traffic service), loaded once. */
let coverage: Promise<Set<string>> | undefined;
function useTrafficCountries(): Set<string> | undefined {
  const [countries, setCountries] = useState<Set<string>>();
  useEffect(() => {
    coverage ??= fetchSources()
      .then(
        (r) =>
          new Set(
            r.sources
              .filter((s) => s.lastSuccessAt && !s.lastError)
              .map((s) => s.country.toLowerCase()),
          ),
      )
      .catch((err) => {
        coverage = undefined;
        throw err;
      });
    let cancelled = false;
    coverage.then((c) => !cancelled && setCountries(c)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return countries;
}

function TrafficSummary({ route }: { route: Route }) {
  const covered = useTrafficCountries();
  const uncovered = useMemo(() => {
    if (!covered) return false;
    const step = Math.max(1, Math.floor(route.shape.length / 40));
    return route.shape.some((p, i) => i % step === 0 && !covered.has(countryAt(p)));
  }, [covered, route.shape]);
  if (route.baselineTimeS === undefined) return null;
  const delayMin = Math.round((route.timeS - route.baselineTimeS) / 60);
  // Without knowing which feeds work (traffic service down) "no delays" would be a guess.
  // Feeds don't cover every road either (in Germany only motorways), so the text says what
  // it rests on: no delays *known*.
  if (delayMin < 1 && !covered) return null;
  // "no delays" only where we'd know: without a feed for part of the route we can't say
  if (delayMin < 1 && uncovered)
    return <p className="traffic-summary">{t("trafficPartlyUnknown")}</p>;
  if (delayMin < 1) return <p className="traffic-summary ok">{t("noTrafficDelay")}</p>;
  return (
    <p className={`traffic-summary ${delayMin >= 10 ? "bad" : "warn"}`}>
      {t("trafficDelay", { min: delayMin })}
    </p>
  );
}

/** Travel time of every mode for the current waypoints (for the mode tabs). */
function useModeDurations(
  waypoints: Array<Place | null>,
  options: RouteOptions,
  when: TransitTime,
  mode: TravelMode,
  /** The current mode's own result: not asked for a second time. */
  currentS: number | undefined,
): Partial<Record<TravelMode, number | null>> {
  const [times, setTimes] = useState<Partial<Record<TravelMode, number | null>>>({});
  const points = waypoints.every(Boolean) ? waypoints.map((w) => (w as Place).lngLat) : undefined;
  const key = JSON.stringify([points, options, when]);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // keep the current mode's time when switching to another mode
  useEffect(() => {
    if (currentS !== undefined) setTimes((prev) => ({ ...prev, [mode]: currentS }));
  }, [mode, currentS]);
  const currentRef = useRef(currentS);
  currentRef.current = currentS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures all inputs
  useEffect(() => {
    // the current mode's own time stays (the effect above may have set it in this commit)
    const own = currentRef.current;
    setTimes(own !== undefined ? { [modeRef.current]: own } : {});
    if (!points || points.length < 2) return;
    const controller = new AbortController();
    const current = modeRef.current;
    fetchModeDurations(points, options, controller.signal, when, current)
      .then((d) => setTimes((prev) => ({ ...prev, ...d })))
      .catch(() => {});
    if (current === "transit") return () => controller.abort();
    // public transport: duration of the next connection from start to destination
    const from = points[0];
    const to = points[points.length - 1];
    if (from && to)
      planTransit(
        {
          from,
          to,
          arriveBy: when.arriveBy,
          quick: true,
          ...(when.time !== undefined ? { time: when.time } : {}),
          ...(options.sharing ? { sharing: true } : {}),
          ...(options.wheelchair ? { wheelchair: true } : {}),
          ...(options.regionalOnly ? { regionalOnly: true } : {}),
        },
        controller.signal,
      )
        .then((plan) => {
          const quickest = shortest(plan.itineraries);
          setTimes((prev) => ({ ...prev, transit: quickest ?? null }));
        })
        .catch((err: unknown) => {
          if ((err as Error).name !== "AbortError")
            setTimes((prev) => ({ ...prev, transit: null }));
        });
    return () => controller.abort();
  }, [key]);
  return times;
}

/** For a trip planned ahead: no live traffic, but the roadworks scheduled for that time. */
function PlannedWorks({
  events,
  options,
  avoided,
  incomplete,
}: {
  events: TrafficEvent[];
  options: RouteOptions;
  avoided: Route["plannedAvoided"];
  incomplete: boolean;
}) {
  const dispatch = useDispatch();
  // feeds list one site per direction or stretch: the same title and dates once in the list
  const seen = new Set<string>();
  const shown = events.filter((e) => {
    const k = `${eventTitle(e)}|${e.direction ?? ""}|${e.endsAt ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const closures = events.some((e) => e.kind === "closure");
  return (
    <>
      <p className="hint">{t("plannedTimeHint")}</p>
      {incomplete ? <p className="status error">{t("plannedIncomplete")}</p> : null}
      {closures || options.avoidPlanned ? (
        <label className="planned-avoid">
          <input
            type="checkbox"
            checked={options.avoidPlanned}
            onChange={(e) =>
              dispatch({ type: "setOptions", options: { avoidPlanned: e.target.checked } })
            }
          />
          {t("avoidPlanned")}
        </label>
      ) : null}
      {avoided === "impossible" ? (
        <p className="status error">{t("avoidPlannedImpossible")}</p>
      ) : typeof avoided === "number" && avoided > 0 ? (
        <p className="traffic-summary ok">
          {avoided === 1 ? t("avoidPlannedOne") : t("avoidPlannedN", { n: avoided })}
        </p>
      ) : null}
      {shown.length ? (
        <details className="route-incidents planned-works">
          <summary>
            <Icon name="warning" size={16} />{" "}
            {shown.length === 1 ? t("plannedOneOnRoute") : t("plannedOnRoute", { n: shown.length })}
          </summary>
          <ul>
            {shown.slice(0, 20).map((e) => (
              <li key={e.id}>
                <strong>{eventTitle(e)}</strong>
                {e.direction ? <span className="muted"> · {e.direction}</span> : null}
                {e.endsAt ? (
                  <span className="muted">
                    {" · "}
                    {t("plannedUntil", { date: formatDateTime(e.endsAt) })}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

/**
 * The quickest of several routes. The router ranks by cost (which weighs more than time), so
 * this is not always the first one. -1 for a single route: "fastest" says nothing then.
 */
function fastestIndex(routes: Array<{ timeS: number }>): number {
  if (routes.length < 2) return -1;
  let best = 0;
  routes.forEach((r, i) => {
    if (r.timeS < (routes[best]?.timeS ?? Infinity)) best = i;
  });
  // "fastest" next to the same displayed time would say nothing: a minute at least
  const bestS = routes[best]?.timeS ?? 0;
  const next = Math.min(...routes.filter((_, i) => i !== best).map((r) => r.timeS));
  return next - bestS >= 60 ? best : -1;
}

export function DirectionsPanel() {
  const state = useAppState();
  const { waypoints, mode, options, routes, selectedRoute, routeStatus, picking, transitTime } =
    state;
  const following = mode !== "transit" && activeTrack(state) !== undefined;
  const dispatch = useDispatch();
  const [saved] = useStored<Place[]>("saved", []);
  const [recent] = useStored<Place[]>("recent", []);
  const suggestions = useMemo(() => [...saved, ...recent].slice(0, 6), [saved, recent]);
  const route = routes[selectedRoute];
  const { onRoute: incidents, avoided, planned, plannedFailed } = useRouteIncidents(route);
  const { itineraries } = state;
  const durations = useModeDurations(
    waypoints,
    options,
    transitTime,
    mode,
    // the quickest connection listed, not the next one (it may wait or go round)
    mode === "transit" ? shortest(itineraries) : routes[0]?.timeS,
  );
  // along a GPX track the other modes' times would be for the direct route
  const failed = routeStatus === "error" || routeStatus === "no-route" || routeStatus === "too-far";
  const modeTimes: Partial<Record<TravelMode, number | null>> = following
    ? routes[0]
      ? { [mode]: routes[0].timeS }
      : {}
    : { ...durations, ...(failed ? { [mode]: null } : {}) };
  const arrival = route ? new Date((route.departAt ?? Date.now()) + route.timeS * 1000) : undefined;

  // the car tab says what drives: "Truck" with truck routing on
  const modeLabel = (mode: TravelMode, label: (typeof MODES)[number]["label"]) => {
    const vehicle = VEHICLES.find((v) => v.id === options.vehicle);
    return mode === "auto" && vehicle && options.vehicle !== "car" ? t(vehicle.label) : t(label);
  };

  return (
    <section className="directions" aria-label={t("directions")}>
      <div
        className="modes"
        role="tablist"
        aria-label={t("travelMode")}
        onKeyDown={(e) => {
          // arrow keys move between the tabs, as for any tab list
          const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          const index = MODES.findIndex((m) => m.mode === mode);
          const next = MODES[(index + step + MODES.length) % MODES.length];
          if (!next) return;
          e.preventDefault();
          dispatch({ type: "setMode", mode: next.mode });
          (
            e.currentTarget.querySelector(`[data-mode="${next.mode}"]`) as HTMLElement | null
          )?.focus();
        }}
      >
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            role="tab"
            data-mode={m.mode}
            tabIndex={mode === m.mode ? 0 : -1}
            aria-selected={mode === m.mode}
            className={mode === m.mode ? "mode active" : "mode"}
            onClick={() => dispatch({ type: "setMode", mode: m.mode })}
            title={modeLabel(m.mode, m.label)}
          >
            <Icon name={m.icon} />
            <span>{modeLabel(m.mode, m.label)}</span>
            <span className="mode-time">
              {typeof modeTimes[m.mode] === "number"
                ? formatDuration(modeTimes[m.mode] as number)
                : modeTimes[m.mode] === null
                  ? "–"
                  : "\u00a0"}
            </span>
          </button>
        ))}
      </div>

      <div className="waypoints">
        {waypoints.map((wp, i) => {
          const isFirst = i === 0;
          const isLast = i === waypoints.length - 1;
          const label = isFirst ? t("from") : isLast ? t("to") : t("via");
          return (
            <div
              // public transport goes start → destination: stops in between are left out
              className={`waypoint${mode === "transit" && i > 0 && i < waypoints.length - 1 ? " skipped" : ""}`}
              // biome-ignore lint/suspicious/noArrayIndexKey: waypoints have no identity besides their position
              key={`${i}-${waypoints.length}`}
            >
              <span
                className={`waypoint-dot ${isFirst ? "start" : isLast ? "end" : "via"}`}
                aria-hidden
              >
                {isFirst ? "" : isLast ? "" : i}
              </span>
              <PlaceInput
                value={wp}
                placeholder={label}
                ariaLabel={label}
                allowMyLocation
                suggestions={suggestions}
                // the first field still to fill in (keyboard users land there)
                autoFocus={i === waypoints.findIndex((w) => !w)}
                onChange={(place) => {
                  dispatch({ type: "setWaypoint", index: i, place });
                  // on to the next field still empty (after the list has closed)
                  if (!place) return;
                  const next = waypoints.findIndex((w, j) => j !== i && !w);
                  if (next >= 0)
                    setTimeout(() => {
                      document
                        .querySelectorAll<HTMLInputElement>(".waypoints .place-input input")
                        [next]?.focus();
                    }, 200);
                }}
                trailing={
                  <button
                    type="button"
                    className={`icon-button small${picking === i ? " active" : ""}`}
                    title={t("chooseOnMap")}
                    aria-label={t("chooseOnMap")}
                    aria-pressed={picking === i}
                    onClick={() =>
                      dispatch({ type: "pickOnMap", index: picking === i ? undefined : i })
                    }
                  >
                    <Icon name="pin" size={16} />
                  </button>
                }
              />
              {waypoints.length > 2 ? (
                <button
                  type="button"
                  className="icon-button small"
                  title={t("removeStop")}
                  aria-label={t("removeStop")}
                  onClick={() => dispatch({ type: "removeWaypoint", index: i })}
                >
                  <Icon name="close" size={16} />
                </button>
              ) : null}
            </div>
          );
        })}
        <div className="waypoint-tools">
          {mode !== "transit" ? (
            <button
              type="button"
              className="link-button"
              onClick={() => dispatch({ type: "addWaypoint" })}
            >
              <Icon name="plus" size={16} /> {t("addStop")}
            </button>
          ) : (
            <span />
          )}
          <OptimizeStops />
          <button
            type="button"
            className="icon-button small"
            title={t("swap")}
            aria-label={t("swap")}
            onClick={() => dispatch({ type: "swapWaypoints" })}
          >
            <Icon name="swap" size={16} />
          </button>
        </div>
        {picking !== undefined ? <p className="hint">{t("chooseOnMap")}</p> : null}
        {mode === "transit" && waypoints.length > 2 ? (
          <p className="hint">{t("transitNoStops")}</p>
        ) : null}
      </div>

      {/* one wrapping row: closed they take one line, an opened one takes the full width */}
      <div className="route-extras">
        {mode === "transit" || mode === "auto" ? <TransitTimeForm /> : null}
        {mode === "transit" ? <TransitOptions /> : null}
        {mode !== "transit" ? <RouteOptionsForm mode={mode} options={options} /> : null}
        {mode !== "transit" ? <TripTools mode={mode} options={options} /> : null}
        {/* on the way somewhere is when people share where they are */}
        <LiveShare />
      </div>

      {routeStatus === "loading" ? (
        <p className="status" role="status">
          {t("routing")}
        </p>
      ) : null}
      {routeStatus === "too-far" ? (
        <p className="status error" role="alert">
          {t("routeTooFar")}
        </p>
      ) : null}
      {routeStatus === "no-route" ? (
        <p className="status error" role="alert">
          {waypoints.some((w) => w && !inCountries(w.lngLat))
            ? t("outsideRegion")
            : mode === "transit" &&
                outsideTransitCoverage(waypoints.flatMap((w) => (w ? [w.lngLat] : [])))
              ? t("transitNotInBelgium")
              : t("noRoute")}
        </p>
      ) : null}
      {routeStatus === "error" ? (
        <p className="status error" role="alert">
          {!navigator.onLine
            ? t("routeOffline")
            : mode === "transit"
              ? t("transitError")
              : t("routeError")}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => dispatch({ type: "retryRoutes" })}
          >
            {t("tryAgain")}
          </button>
        </p>
      ) : null}

      {mode === "transit" &&
      routeStatus !== "no-route" &&
      outsideTransitCoverage(waypoints.flatMap((w) => (w ? [w.lngLat] : []))) ? (
        // some trains from the Dutch feed may show: say that Belgium's own lines are missing
        <p className="hint">{t("transitPartlyBelgium")}</p>
      ) : null}
      {mode === "transit" ? <TransitResults /> : null}

      {routes.length > 0 ? (
        <ul className="route-list">
          {routes.map((r, i, all) => (
            <li key={r.id}>
              <button
                type="button"
                className={`route-option${i === selectedRoute ? " selected" : ""}`}
                onClick={() => dispatch({ type: "selectRoute", index: i })}
              >
                <span className="route-time">{formatDuration(r.timeS)}</span>
                <span className="route-distance">{formatDistance(r.lengthM)}</span>
                {r.via.length ? (
                  <span className="route-via">
                    {t("viaRoads")} {r.via.join(", ")}
                  </span>
                ) : null}
                {i === fastestIndex(all) || r.hasToll || r.hasFerry ? (
                  <span className="route-badges">
                    {i === fastestIndex(all) ? <span className="badge">{t("fastest")}</span> : null}
                    {r.hasToll ? <span className="badge neutral">{t("routeHasToll")}</span> : null}
                    {r.hasFerry ? (
                      <span className="badge neutral">{t("routeHasFerry")}</span>
                    ) : null}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {route ? (
        <div className="route-details">
          <div className="route-summary">
            <div>
              <strong>{formatDuration(route.timeS)}</strong> · {formatDistance(route.lengthM)}
              {arrival ? (
                <span className="muted">
                  {" · "}
                  {route.departAt !== undefined
                    ? `${formatTime(new Date(route.departAt))}–${formatTime(arrival)}`
                    : t("arriveAround", { time: formatTime(arrival) })}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="action primary"
              onClick={() => dispatch({ type: "startNavigation" })}
            >
              <Icon name="navigation" />
              <span>{t("start")}</span>
            </button>
          </div>
          <RouteActions route={route} waypoints={waypoints.filter((w): w is Place => !!w)} />
          {selectedRoute === 0 ? <TrafficSummary route={route} /> : null}
          {mode === "auto" && options.vehicle !== "truck" ? (
            <EnergyLine
              route={route}
              electric={options.vehicle === "car" && options.evRangeKm > 0}
            />
          ) : null}
          {mode === "auto" && options.vehicle === "car" && options.evRangeKm > 0 ? (
            <EvStops route={route} rangeKm={options.evRangeKm} />
          ) : null}
          {mode === "pedestrian" && options.wheelchair && hasSteps(route) ? (
            <p className="status error">{t("wheelchairSteps")}</p>
          ) : null}
          <WeatherWarnings points={samplesAlong(route.shape)} />
          {mode === "auto" ? <RouteZones route={route} vehicle={options.vehicle} /> : null}
          {mode === "auto" && route.timeRestricted ? (
            <p className="hint">{t("routeTimeRestricted")}</p>
          ) : null}
          {mode === "auto" && options.avoidHighways && route.hasHighway ? (
            // Valhalla treats "avoid" as a strong preference, not a ban
            <p className="hint">{t("usesMotorwayAnyway")}</p>
          ) : null}
          {selectedRoute === 0 && avoided.length ? (
            <ul className="avoided-closures">
              {avoided.slice(0, 3).map((e) => (
                <li key={e.id}>
                  <Icon name="warning" size={16} />{" "}
                  {e.road || !e.measure
                    ? t("avoidsClosure", { road: e.road ?? e.title.split("|")[0]?.trim() ?? "" })
                    : `${t("avoidsAClosure")}: ${eventTitle(e)}`}
                  {e.direction ? <span className="muted"> · {e.direction}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {incidents.length ? (
            <details className="route-incidents">
              <summary>
                <Icon name="warning" size={16} />{" "}
                {incidents.length === 1
                  ? t("trafficIncidentOnRoute")
                  : t("trafficIncidentsOnRoute", { n: incidents.length })}
              </summary>
              <ul>
                {incidents.map((e) => (
                  <li key={e.id}>
                    <strong>{eventTitle(e)}</strong>
                    {e.direction ? <span className="muted"> · {e.direction}</span> : null}
                    {e.delayMinutes ? <span> · {t("delay", { min: e.delayMinutes })}</span> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {route.departAt !== undefined ? (
            <PlannedWorks
              events={planned}
              options={options}
              avoided={route.plannedAvoided}
              incomplete={!!route.plannedIncomplete || !!plannedFailed}
            />
          ) : null}
          <ElevationChart route={route} />
          <RoadBreakdownChart route={route} />
          <AlongRoute route={route} />
          <ol className="maneuvers">
            {route.maneuvers.map((m) => (
              <li key={`${m.beginShapeIndex}-${m.endShapeIndex}-${m.type}`}>
                <Icon name={maneuverIcon(m.type)} />
                <div>
                  <div>{withOneLanguage(m.instruction, m.streetNames, language)}</div>
                  {m.sign?.exitNumber || m.sign?.branch.length ? (
                    <div className="maneuver-sign">
                      {m.sign.exitNumber ? (
                        <span className="exit-number">
                          {t("exitNumber", { n: m.sign.exitNumber })}
                        </span>
                      ) : null}
                      {m.sign.branch.map((b) => (
                        <span key={b} className="road-shield">
                          {b}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {m.lengthM > 0 ? <div className="muted">{formatDistance(m.lengthM)}</div> : null}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
