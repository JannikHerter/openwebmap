import type { TrafficEvent } from "@openwebmap/shared";
import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import {
  memo,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { RouteZones } from "../lez/RouteZones.tsx";
import { useDistances } from "../lib/DistanceSettings.tsx";
import {
  formatDate,
  formatDateTimeAt,
  formatDecimal,
  formatDuration,
  formatTimeAt,
  sameDay,
} from "../lib/format.ts";
import { formatSpan } from "../lib/formatSpan.ts";
import type { LngLat } from "../lib/geo.ts";
import { direction, locale, type MessageKey, speechLanguage, t, tn } from "../lib/i18n.ts";
import { bothScripts } from "../lib/latin.ts";
import { inCountries, unservedCountry, useCountryAt, useInClosedArea } from "../lib/region.ts";
import { useZoneAt } from "../lib/zone.ts";
import { LiveShare, LiveShareSection } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { prepareRules } from "../nav/rules.ts";
import { withOneLanguage } from "../nav/wording.ts";
import { OutingCard, useOutingHome } from "../outing/OutingCard.tsx";
import { countryName, type Place } from "../search/photon.ts";
import { SunNote, sunText, useRouteSun } from "../sky/RouteSun.tsx";
import {
  activeTrack,
  routeRequestKey,
  type TransitTime,
  tripKey,
  useAppState,
  useDispatch,
} from "../state.tsx";
import { causeLabel, eventTitle } from "../traffic/labels.ts";
import { fetchSources } from "../traffic/panelApi.ts";
import { useRouteIncidents } from "../traffic/useRouteIncidents.ts";
import {
  outsideTransitCoverage,
  partialTransitCoverage,
  TRANSIT_GAP_TEXTS,
} from "../transit/coverage.ts";
import { Following } from "../transit/Following.tsx";
import { optionsQuery, planTransit, withWalk } from "../transit/motis.ts";
import {
  RentalResults,
  TransitDateTime,
  TransitModes,
  TransitOptions,
  TransitResults,
  TransitWhen,
} from "../transit/TransitPanel.tsx";
import { TrackPreview } from "../trip/TrackDialog.tsx";
import { TripTools } from "../trip/TripTools.tsx";
import { Icon } from "../ui/Icon.tsx";
import { reveal } from "../ui/layout.ts";
import { samplesAlong, WeatherWarnings } from "../weather/WeatherWarnings.tsx";
import { AlongRoute } from "./AlongRoute.tsx";
import { routeChoices } from "./alternatives.ts";
import { DepartureComparison } from "./DepartureComparison.tsx";
import { ElevationChart } from "./ElevationChart.tsx";
import { ChargeFields, chargingVisits, EnergyLine, EvStops } from "./EvStops.tsx";
import { batteryOf, needsCharging } from "./ev.ts";
import { SAC_LEVELS, type WalkType } from "./hiking.ts";
import { maneuverIcon } from "./maneuvers.ts";
import { type MissedStop, missedStops, stopsToReach } from "./missedStops.ts";
import { VehicleField } from "./OwnVehicles.tsx";
import { PinRoute } from "./PinnedRoutes.tsx";
import { useRefreshRoute } from "./RefreshRoute.tsx";
import { RoadBreakdownChart, sacLabel, useRoadBreakdown } from "./RoadBreakdown.tsx";
import { RouteActions } from "./RouteActions.tsx";
import { RouteErrorText } from "./RouteErrorText.tsx";
import { routeEnergy } from "./routeEnergy.ts";
import { StopTimes } from "./StopTimes.tsx";
import { TurnPreview } from "./TurnPreview.tsx";
import { useRouteClock } from "./useRouteClock.ts";
import { useTripUse } from "./useTripUse.ts";
import {
  type BikeType,
  costingOptions,
  fetchModeDuration,
  hasSteps,
  invalidTruck,
  isArrival,
  isMotorised,
  type ModeTime,
  optimizeStopOrder,
  type Route,
  type RouteOptions,
  routeLimitM,
  routeSpeed,
  routeTimes,
  SPEED_RANGE,
  type StreetMode,
  speedApplies,
  supportsEco,
  TRUCK_HEIGHT,
  TRUCK_WEIGHT,
  type TravelMode,
  truckDimension,
  type Vehicle,
} from "./valhalla.ts";
import { chosenVehicle, useVehicles } from "./vehicles.ts";
import { isFixed, waitedS } from "./visits.ts";
import { type LegLabel, Waypoints } from "./Waypoints.tsx";
import "./mapCredits.css";
import "./mapLegends.css";
import "./mapMenu.css";
import "./offlineNotice.css";
import "./refreshRoute.css";

/** The quickest of a list of connections (seconds), if any. */
const shortest = (list: Array<{ durationS: number }>): ModeTime | undefined =>
  list.length ? { seconds: Math.min(...list.map((i) => i.durationS)) } : undefined;

/** `short`: the name on the mode tab (the full one is in the vehicle select). */
const VEHICLES: Array<{ id: Vehicle; label: MessageKey; short: MessageKey }> = [
  { id: "car", label: "vehicleCar", short: "car" },
  { id: "motorcycle", label: "vehicleMotorcycle", short: "vehicleMotorcycle" },
  { id: "scooter", label: "vehicleScooter", short: "vehicleScooterShort" },
  { id: "truck", label: "vehicleTruck", short: "vehicleTruckShort" },
];

const BIKES: Array<{ id: BikeType; label: MessageKey }> = [
  { id: "city", label: "bikeCity" },
  { id: "road", label: "bikeRoad" },
  { id: "mountain", label: "bikeMountain" },
  { id: "ebike", label: "bikeEbike" },
];

/** The "avoid …" options that apply to this mode and vehicle. */
function avoidKeys(
  mode: StreetMode,
  options: RouteOptions,
): Array<"avoidTolls" | "avoidHighways" | "avoidFerries"> {
  if (mode !== "auto") return ["avoidFerries"];
  return options.vehicle === "scooter"
    ? ["avoidTolls", "avoidFerries"]
    : ["avoidTolls", "avoidHighways", "avoidFerries"];
}

/**
 * Electric takes effect once the driver enters a range. Keep "3" and "30" on the way
 * to "300" in the field without changing the saved range or planning charging stops.
 */
function CarEngineField({ options }: { options: RouteOptions }) {
  const dispatch = useDispatch();
  const { kmPerUnit, symbol } = useDistances();
  const range = Math.round(options.evRangeKm / kmPerUnit);
  const min = Math.round(50 / kmPerUnit);
  const max = Math.round(1000 / kmPerUnit);
  const [draft, setDraft] = useState<string | null>(null);
  const electric = options.evRangeKm > 0 || draft !== null;
  return (
    <>
      <label className="select-row">
        {t("carEngine")}
        <select
          value={electric ? "electric" : options.carFuel}
          onChange={({ currentTarget: { value } }) => {
            if (value === "electric") {
              setDraft("");
              return;
            }
            setDraft(null);
            dispatch({
              type: "setOptions",
              options: { carFuel: value as RouteOptions["carFuel"], evRangeKm: 0 },
            });
          }}
        >
          <option value="petrol">{t("enginePetrol")}</option>
          <option value="diesel">{t("engineDiesel")}</option>
          <option value="hybrid">{t("engineHybrid")}</option>
          <option value="electric">{t("engineElectric")}</option>
        </select>
      </label>
      {electric ? (
        <label className="select-row">
          {t("evRange", { unit: symbol })}
          <input
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            placeholder={`${min}–${max}`}
            // biome-ignore lint/a11y/noAutofocus: just chosen Electric, which needs a range; leaving the field empty goes back to the saved fuel
            autoFocus={draft !== null}
            value={draft ?? range}
            onChange={({ currentTarget: field }) => {
              setDraft(field.value);
              if (!field.validity.valid) return;
              const value = field.value === "" ? 0 : field.valueAsNumber;
              // typing the shown, rounded miles again keeps the exact range
              if (value === range) return;
              dispatch({
                type: "setOptions",
                options: { evRangeKm: Math.round(value * kmPerUnit) },
              });
            }}
            onBlur={() => setDraft(null)}
          />
        </label>
      ) : null}
    </>
  );
}

/** Keep a typo in the field for correction, out of the route and saved settings. */
function TruckField({
  label,
  range,
  value,
  set,
}: {
  label: string;
  range: { min: number; max: number };
  value: number | null;
  set: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const invalid = truckDimension(value, range) === null;
  return (
    <div>
      <label>
        {label}
        <input
          type="number"
          inputMode="decimal"
          min={range.min}
          max={range.max}
          step="any"
          required
          aria-invalid={invalid}
          aria-describedby={invalid ? id : undefined}
          value={value ?? draft}
          onChange={(e) => {
            const next = truckDimension(e.target.valueAsNumber, range);
            setDraft(next === null ? e.target.value : "");
            set(next);
          }}
        />
      </label>
      {invalid ? (
        <div className="status error" id={id} role="alert">
          {t("truckRange", { min: range.min.toLocaleString(locale), max: range.max })}
        </div>
      ) : null}
    </div>
  );
}

const SPEED_LABEL = {
  auto: "motorwaySpeed",
  bicycle: "cyclingSpeed",
  pedestrian: "walkingSpeed",
} as const;

function SpeedField({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  const dispatch = useDispatch();
  const [draft, setDraft] = useState<string | null>(null);
  const { min, max } = SPEED_RANGE[mode];
  const id = useId();
  return (
    <div>
      <label className="select-row">
        {t(SPEED_LABEL[mode])}
        <input
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step="any"
          placeholder={t("speedAuto")}
          aria-describedby={id}
          value={draft ?? routeSpeed(mode, options) ?? ""}
          onChange={({ currentTarget: field }) => {
            setDraft(field.value);
            if (!field.validity.valid) return;
            const speeds = { ...options.speeds };
            if (field.value === "") delete speeds[mode];
            else speeds[mode] = field.valueAsNumber;
            dispatch({ type: "setOptions", options: { speeds } });
          }}
          onBlur={() => setDraft(null)}
        />
      </label>
      <div id={id} className="muted">
        {min}–{max}
        {mode === "auto" ? ` · ${t("motorwaySpeedHint")}` : null}
      </div>
    </div>
  );
}

function RouteOptionsFields({ mode, options }: { mode: StreetMode; options: RouteOptions }) {
  const dispatch = useDispatch();
  const set = (o: Partial<RouteOptions>) => dispatch({ type: "setOptions", options: o });
  const avoid = avoidKeys(mode, options);
  const own = chosenVehicle(useVehicles()[0], options);
  return (
    <div className="route-options">
      {mode === "auto" ? <VehicleField options={options} own={own} kinds={VEHICLES} /> : null}
      {/* an own vehicle knows its engine, range and size */}
      {mode === "auto" && options.vehicle === "car" && !own ? (
        <CarEngineField options={options} />
      ) : null}
      {mode === "auto" && options.vehicle === "car" && options.evRangeKm > 0 ? (
        <ChargeFields options={options} />
      ) : null}
      {mode === "auto" && supportsEco(options.vehicle) ? (
        <label className="check-row">
          <input
            type="checkbox"
            checked={options.eco}
            onChange={(e) => set({ eco: e.target.checked })}
          />
          {t("ecoRoute")}
        </label>
      ) : null}
      {mode === "auto" && options.vehicle === "truck" && !own ? (
        <div className="truck-dimensions">
          <TruckField
            label={t("truckHeight")}
            range={TRUCK_HEIGHT}
            value={options.truckHeightM}
            set={(truckHeightM) => set({ truckHeightM })}
          />
          <TruckField
            label={t("truckWeight")}
            range={TRUCK_WEIGHT}
            value={options.truckWeightT}
            set={(truckWeightT) => set({ truckWeightT })}
          />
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
      {mode === "pedestrian" && !options.wheelchair ? (
        <label className="select-row">
          {t("walkType")}
          <select
            value={options.walkType}
            onChange={(e) => set({ walkType: e.target.value as WalkType })}
          >
            <option value="walk">{t("walkTypeWalk")}</option>
            <option value="hike">{t("walkTypeHike")}</option>
          </select>
        </label>
      ) : null}
      {mode === "pedestrian" && !options.wheelchair && options.walkType === "hike" ? (
        <div className="select-row">
          <label htmlFor="hike-difficulty">{t("hikeDifficulty")}</label>
          <span className="wrapped-select">
            <span aria-hidden="true">{sacLabel(options.hikeDifficulty)}</span>
            <select
              id="hike-difficulty"
              value={options.hikeDifficulty}
              onChange={(e) => set({ hikeDifficulty: Number(e.target.value) })}
            >
              {SAC_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {sacLabel(level)}
                </option>
              ))}
            </select>
          </span>
        </div>
      ) : null}
      {/* a wheelchair route (from public transport's options or a link) is never a hike */}
      {mode === "pedestrian" && (options.wheelchair || options.walkType !== "hike") ? (
        <label className="check-row">
          <input
            type="checkbox"
            checked={options.wheelchair}
            onChange={(e) => set({ wheelchair: e.target.checked })}
          />
          {t("wheelchairAvoidSteps")}
        </label>
      ) : null}
      {speedApplies(mode, options) ? <SpeedField key={mode} mode={mode} options={options} /> : null}
      {avoid.map((key) => (
        <label key={key} className="check-row">
          <input
            type="checkbox"
            checked={options[key]}
            onChange={(e) => set({ [key]: e.target.checked })}
          />
          {t(key)}
        </label>
      ))}
    </div>
  );
}

/** How many non-default options are on (for the Options button). */
function activeOptions(mode: TravelMode, options: RouteOptions, fewerTransfers: boolean): number {
  if (mode === "transit")
    return [
      options.wheelchair,
      options.sharing && !options.wheelchair && !options.bikeOnBoard,
      options.regionalOnly,
      options.chances,
      fewerTransfers,
      options.bikeOnBoard,
      options.parkRide && !options.wheelchair,
    ].filter(Boolean).length;
  return [
    routeSpeed(mode, options) !== undefined,
    ...avoidKeys(mode, options).map((key) => options[key]),
    mode === "auto" && supportsEco(options.vehicle) && options.eco,
    mode === "auto" &&
      options.vehicle === "car" &&
      (options.evRangeKm > 0 || options.carFuel !== "petrol"),
    mode === "pedestrian" && options.wheelchair,
    mode === "pedestrian" && !options.wheelchair && options.walkType === "hike",
    // another vehicle or bike than the default counts as one setting
    mode === "auto" && options.vehicle !== "car",
    mode === "bicycle" && options.bikeType !== "city",
  ].filter(Boolean).length;
}

/**
 * The router took the nearest way the trip may use, which can be far from a stop: a hike
 * limited to T1 that "arrives" 2 km below the Zugspitzplatt, a drive to a hut in the woods.
 * Say so, and that the time is without the rest (RouteLayer dots it on the map); on a hike
 * below the highest grade, its limit may be why.
 */
function MissedStopNote({
  route,
  missed,
  lastIndex,
  hike,
}: {
  route: Route;
  missed: MissedStop;
  lastIndex: number;
  hike: boolean;
}) {
  const { formatDistance } = useDistances();
  const distance = formatDistance(missed.meters);
  const text =
    missed.index === 0
      ? t("routeStartsFar", { distance })
      : missed.index === lastIndex
        ? t("routeEndsShort", { distance })
        : t("routeMissesStop", { distance, n: missed.index });
  // a car park some way from the door is nothing unusual, a walk that doesn't get there is
  const tone = isMotorised(route.costing) ? "info" : "bad";
  return (
    <p className={`fact ${tone} small route-ends-short`}>
      <Icon name="pin" size={16} />
      <span>
        {text} {t("routeGapNotInTime")}
        {hike ? ` ${t("routeShortHike")}` : null}
      </span>
    </p>
  );
}

type Extra = "options" | "tools" | "modes";

/**
 * Departure time, Options and Trip tools as one row of buttons under the stops; the one opened
 * shows its fields below the row, so the row itself never moves.
 */
function RouteToolbar({ outingHome }: { outingHome: LngLat | undefined }) {
  const [open, setOpen] = useState<Extra>();
  const panelId = useId();
  const state = useAppState();
  const { mode, options, outing, fewerTransfers, preferredModes, waypoints, transitTime } = state;
  const tools = mode !== "transit";
  const dispatch = useDispatch();
  const canRent =
    !options.wheelchair &&
    waypoints.length === 2 &&
    !waypoints.includes(null) &&
    ((mode === "bicycle" && !outing && !activeTrack(state)) ||
      (mode === "transit" && !options.bikeOnBoard && transitTime.time === undefined));
  // the clock matters for public transport, for traffic on the road and for an Outing
  const timed = mode === "transit" || mode === "auto" || outing !== undefined;
  const shown = (open === "tools" && !tools) || (open === "modes" && tools) ? undefined : open;
  // Trip tools stay mounted once opened: a typed junction list or a running request survives
  // a look at the options
  const [toolsMounted, setToolsMounted] = useState(false);
  if (shown === "tools" && !toolsMounted) setToolsMounted(true);
  const count = activeOptions(mode, options, fewerTransfers);
  // an opened card comes into view with its buttons (on a phone it can open below the
  // visible part); taller than the panel, the buttons stay at the top
  useEffect(() => {
    if (!shown) return;
    const id = shown === "tools" ? `${panelId}-tools` : panelId;
    reveal(document.getElementById(id)?.closest(".route-extras"));
  }, [shown, panelId]);
  // text and chevron only: with an icon too, German, French and Dutch don't fit on one row
  // the count, not the settings' names: those don't fit in a button in every language
  const chip = (id: Extra, label: string, value?: number) => (
    <button
      type="button"
      className={`chip-button toolbar-chip ${id}-toggle${shown === id ? " active" : ""}`}
      aria-expanded={shown === id}
      {...(shown === id ? { "aria-controls": id === "tools" ? `${panelId}-tools` : panelId } : {})}
      onClick={() => setOpen(shown === id ? undefined : id)}
    >
      <span>{label}</span>
      {value ? (
        <>
          <span className="chip-value" aria-hidden>
            {value}
          </span>
          <span className="visually-hidden">{t("optionsOn", { n: value })}</span>
        </>
      ) : null}
    </button>
  );
  return (
    <div className="route-extras">
      <div className="route-toolbar">
        {timed ? <TransitWhen /> : null}
        {chip("options", t("options"), count)}
        {tools
          ? chip("tools", t("tripTools"))
          : chip("modes", t("transitModes"), preferredModes.length)}
        {canRent ? (
          <button
            type="button"
            className="chip-button"
            onClick={() => dispatch({ type: "openRentals" })}
          >
            <Icon name="bike" size={16} />
            {t("directRentals")}
          </button>
        ) : null}
        {/* after the buttons, also for the keyboard: it is drawn on a row of its own */}
        {timed ? <TransitDateTime outingHome={outingHome} /> : null}
      </div>
      {shown !== "options" && invalidTruck(mode, options) ? (
        <p className="status error" role="alert">
          {t("truckDimensionsInvalid")}
        </p>
      ) : null}
      {shown === "modes" ? (
        <section className="route-extra" id={panelId} aria-label={t("transitModes")}>
          <TransitModes />
        </section>
      ) : null}
      {shown === "options" ? (
        <section className="route-extra" id={panelId} aria-label={t("options")}>
          {mode === "transit" ? (
            <TransitOptions />
          ) : (
            <RouteOptionsFields mode={mode} options={options} />
          )}
        </section>
      ) : null}
      {tools && toolsMounted ? (
        <section
          className="route-extra"
          id={`${panelId}-tools`}
          aria-label={t("tripTools")}
          hidden={shown !== "tools"}
        >
          <TripTools mode={mode} options={options} shown={shown === "tools"} />
        </section>
      ) : null}
    </div>
  );
}

/** When the user last scrolled by hand and last moved the focus (see StickySummary). */
const activity = { scrolled: 0, focused: 0 };
let tracking = false;
function trackActivity() {
  if (tracking) return;
  tracking = true;
  const scrolled = () => {
    activity.scrolled = performance.now();
  };
  const focused = () => {
    activity.focused = performance.now();
  };
  const options = { capture: true, passive: true };
  document.addEventListener("wheel", scrolled, options);
  document.addEventListener("touchmove", scrolled, options);
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "PageUp" || e.key === "PageDown") scrolled();
    },
    options,
  );
  // a press on the panel itself is its scrollbar; on a control it counts as using it
  document.addEventListener(
    "pointerdown",
    (e) => {
      if ((e.target as Element | null)?.classList?.contains("panel-body")) scrolled();
      else focused();
    },
    options,
  );
  document.addEventListener("focusin", focused, options);
}

/**
 * The selected route's time and Start. While it is below the visible part of the panel (a
 * phone with alternatives) it stays at the panel's bottom edge if there's room to edit above it.
 */
function StickySummary({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const [inline, setInline] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    const root = el?.closest(".panel-body");
    if (!el || !root) return;
    // it sits 1px past the edge while stuck: then it isn't fully visible
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const below = entry.boundingClientRect.top > (entry.rootBounds?.top ?? 0);
        setStuck(entry.intersectionRatio < 1 && below);
      },
      { root, threshold: [1] },
    );
    observer.observe(el);
    // what scrolls into view (a focused control, an opened card) stops above it: its height
    // depends on the lines it has and the width (see .panel-body scroll-padding-bottom)
    const panel = root as HTMLElement;
    const measure = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      // Leave space for a full row of travel modes and its gap. In short windows or
      // at high zoom, let Start scroll with the directions instead of covering the form.
      setInline(panel.clientHeight - height < 96);
      panel.style.setProperty("--summary-h", `${height}px`);
    };
    // now (a layout effect runs before the effects that scroll something into view), and on
    // every change of size
    measure();
    // back after a recalculation (an option toggled): the panel scrolled while the bar was
    // gone, and the focused control could now be under it. Not if the user has scrolled
    // since focusing it: that scroll stays
    trackActivity();
    const focused = document.activeElement;
    const inPanel = focused && focused !== el && root.contains(focused) && !el.contains(focused);
    if (inPanel && activity.focused > activity.scrolled) reveal(focused);
    const sized = new ResizeObserver(measure);
    sized.observe(el, { box: "border-box" });
    sized.observe(panel);
    return () => {
      observer.disconnect();
      sized.disconnect();
      panel.style.removeProperty("--summary-h");
    };
  }, []);
  return (
    <div className={`route-summary${inline ? " inline" : stuck ? " stuck" : ""}`} ref={ref}>
      {children}
    </div>
  );
}

/** "Optimise stop order" for trips with at least two intermediate stops. */
function OptimizeStops() {
  const state = useAppState();
  const { waypoints, mode, options } = state;
  // A fixed visit rules out reordering even when it doesn't change the route request.
  const basedOn =
    waypoints.length >= 4 && !waypoints.slice(1, -1).some((w) => isFixed(w?.visit))
      ? tripKey(state)
      : "";
  const dispatch = useDispatch();
  const [status, setStatus] = useState<"idle" | "busy" | "failed">("idle");
  const pending = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the trip changes
  useEffect(() => {
    setStatus("idle");
    return () => pending.current?.abort();
  }, [basedOn]);
  if (!basedOn || mode === "transit" || invalidTruck(mode, options) || !waypoints.every(Boolean))
    return null;
  const places = waypoints as Place[];
  const run = () => {
    setStatus("busy");
    const controller = new AbortController();
    pending.current = controller;
    optimizeStopOrder(
      places.map((p) => p.lngLat),
      mode,
      options,
      controller.signal,
    )
      .then((order) => {
        if (controller.signal.aborted) return;
        setStatus("idle");
        // dropped by the reducer if the stops were changed meanwhile
        if (order.some((i, n) => i !== n)) dispatch({ type: "reorderWaypoints", order, basedOn });
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("failed");
      });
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

const nameOf = (country: string) => countryName(country) ?? country.toUpperCase();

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

function AvoidedClosure({ event }: { event: TrafficEvent }) {
  const road = event.road?.trim();
  return (
    <span>
      {road ? t("avoidsClosure", { road }) : t("avoidsAClosure")}
      {event.cause ? ` · ${causeLabel(event.cause)}` : null}
      {event.direction ? <span className="muted"> · {event.direction}</span> : null}
    </span>
  );
}

function TrafficSummary({ route, detour }: { route: Route; detour: boolean }) {
  const covered = useTrafficCountries();
  if (route.trafficIncomplete)
    return (
      <p className="fact warn">
        <Icon name="warning" size={16} />
        <span>{t("routeTrafficIncomplete")}</span>
      </p>
    );
  const uncovered = covered && route.countries?.some((c) => !covered.has(c));
  if (route.baselineTimeS === undefined) return null;
  const delayMin = Math.round((route.timeS - route.baselineTimeS) / 60);
  // Without knowing which feeds work (traffic service down) "no delays" would be a guess.
  // Feeds don't cover every road either (in Germany only motorways), so the text says what
  // it rests on: no delays *known*.
  if (delayMin < 1 && !(covered && route.countries)) return null;
  // "no delays" only where we'd know: without a feed for part of the route we can't say
  if (delayMin < 1 && uncovered)
    return (
      <p className="fact traffic-summary">
        <Icon name="traffic" size={16} />
        <span>{t("trafficPartlyUnknown")}</span>
      </p>
    );
  if (delayMin < 1 && detour) return null;
  if (delayMin < 1)
    return (
      <p className="fact traffic-summary ok">
        <Icon name="traffic" size={16} />
        <span>{t("noTrafficDelay")}</span>
      </p>
    );
  return (
    <p className={`fact traffic-summary ${delayMin >= 10 ? "bad" : "warn"}`}>
      <Icon name="traffic" size={16} />
      <span>{t("trafficDelay", { min: delayMin })}</span>
    </p>
  );
}

interface Trip {
  points?: LngLat[];
  options: RouteOptions;
  when: TransitTime;
  mode: TravelMode;
  current?: ModeTime;
  attempt: number;
}

/**
 * Each tab keeps its time while its own request is unchanged. For example, changing
 * "avoid tolls" replans the drive but doesn't need another train, bike or walking route.
 * Switching tabs uses the selected mode's full result, even if a preview was still loading.
 */
function useModeTime(tab: TravelMode, { points, options, when, mode, current, attempt }: Trip) {
  const selected = tab === mode;
  const own = selected ? current : undefined;
  const from = points?.[0];
  const to = points?.at(-1);
  const transit =
    tab === "transit" && from && to
      ? { from, to, ...when, quick: true, ...optionsQuery(options) }
      : undefined;
  const invalid = invalidTruck(tab, options);
  const key =
    points &&
    !invalid &&
    JSON.stringify(
      tab === "transit"
        ? transit
        : [
            points,
            costingOptions(tab, options, when.time === undefined),
            // Motorway speed adjusts the time after routing, outside costingOptions.
            tab === "auto" ? routeSpeed(tab, options) : null,
            // A full driving route may include a detour around a planned closure.
            tab === "auto" && when.time !== undefined ? [when, options.avoidPlanned] : null,
          ],
    );
  const [answer, setAnswer] = useState<{ key: string; time: ModeTime | null; attempt: number }>();
  // Refresh retries missing times too, without discarding successful previews.
  const cached =
    answer && answer.key === key && (answer.time !== null || answer.attempt === attempt)
      ? answer.time
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key represents the request for this tab
  useEffect(() => {
    if (!points || !key) {
      setAnswer(undefined);
      return;
    }
    if (own !== undefined) {
      if (own !== cached) setAnswer({ key, time: own, attempt });
      return;
    }
    if (cached !== undefined) return;
    setAnswer(undefined);
    if (selected) return;

    const controller = new AbortController();
    const { signal } = controller;
    let time: Promise<ModeTime | null>;
    if (tab === "transit") {
      if (!transit) return;
      time = planTransit(transit, signal).then((plan) => shortest(withWalk(plan)) ?? null);
    } else {
      // The tab open now decides how much to ask for. Opening another one doesn't start over:
      // that would throw away seconds of searching.
      time = fetchModeDuration(points, tab, options, signal, when, mode);
    }
    time
      .catch(() => null)
      .then((result) => {
        if (!signal.aborted) setAnswer({ key, time: result, attempt });
      });
    return () => controller.abort();
  }, [key, selected, own, cached, attempt]);
  return points && invalid && !selected ? null : (own ?? cached);
}

function useModeDurations(
  waypoints: Array<Place | null> | undefined,
  options: RouteOptions,
  when: TransitTime,
  mode: TravelMode,
  current: ModeTime | undefined,
  attempt = 0,
) {
  const points =
    waypoints && waypoints.length >= 2 && waypoints.every(Boolean)
      ? waypoints.map((w) => (w as Place).lngLat)
      : undefined;
  const trip = { points, options, when, mode, current, attempt };
  return {
    auto: useModeTime("auto", trip),
    bicycle: useModeTime("bicycle", trip),
    pedestrian: useModeTime("pedestrian", trip),
    transit: useModeTime("transit", trip),
  };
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
  const zoneAt = useZoneAt();
  const eventZone = ({ geometry }: TrafficEvent) =>
    zoneAt((geometry.type === "Point" ? geometry.coordinates : geometry.coordinates[0]) as LngLat);
  // feeds list one site per direction or stretch: the same title and dates once in the list
  const seen = new Set<string>();
  const shown = events.filter((e) => {
    const k = `${eventTitle(e)}|${e.direction ?? ""}|${e.endsAt ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const canAvoid = events.some((e) => e.kind === "closure" && e.routable);
  const displayOnly = events.some((e) => e.kind === "closure" && !e.routable);
  const avoidedAny = typeof avoided === "number" && avoided > 0;
  return (
    <>
      <p className="fact">
        <Icon name="calendar" size={16} />
        <span>{t("plannedTimeHint")}</span>
      </p>
      {incomplete ? (
        <p className="fact bad">
          <Icon name="warning" size={16} />
          <span>{t("plannedIncomplete")}</span>
        </p>
      ) : null}
      {canAvoid || options.avoidPlanned ? (
        <label className="check-row planned-avoid">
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
        <p className="fact bad">
          <Icon name="warning" size={16} />
          <span>{t("avoidPlannedImpossible")}</span>
        </p>
      ) : avoidedAny ? (
        <p className="fact ok">
          <Icon name="directions" size={16} />
          <span>{tn("avoidedPlanned", avoided)}</span>
        </p>
      ) : null}
      {displayOnly ? (
        <p className="fact">
          <Icon name="info" size={16} />
          <span>{t(canAvoid || avoidedAny ? "someClosuresInfoOnly" : "closuresInfoOnly")}</span>
        </p>
      ) : null}
      {shown.length ? (
        <details className="route-incidents planned-works">
          <summary>
            <Icon name="warning" size={16} /> {tn("plannedOnRoute", shown.length)}
          </summary>
          <ul>
            {shown.slice(0, 20).map((e) => (
              <li key={e.id}>
                <strong>{eventTitle(e)}</strong>
                {e.direction ? <span className="muted"> · {e.direction}</span> : null}
                {e.endsAt ? (
                  <span className="muted">
                    {" · "}
                    {t("plannedUntil", { date: formatDateTimeAt(e.endsAt, eventZone(e)) })}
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

function BorderNotice() {
  return (
    <span className="leg-alert">
      <Icon name="warning" size={16} />
      {t("routeCrossesBorder")}
    </span>
  );
}

export function DirectionsPanel() {
  const { formatDistance } = useDistances();
  // from the start: a control focused before the first route arrives counts too
  useEffect(trackActivity, []);
  useEffect(prepareRules, []);
  // Chrome lists its voices a moment after the first request: ask before navigation starts, or
  // its banner says there is no voice.
  useEffect(() => {
    if (typeof speechSynthesis !== "undefined") speechSynthesis.getVoices();
  }, []);
  const state = useAppState();
  const { waypoints, mode, options, routes, selectedRoute, routeStatus, transitTime } = state;
  const following = mode !== "transit" && activeTrack(state) !== undefined;
  const dispatch = useDispatch();
  const { refresh } = useRefreshRoute();
  const route = routes[selectedRoute];
  const sunAlong = useRouteSun(
    routes,
    routeStatus === "ready" && (mode === "pedestrian" || mode === "bicycle") && !state.outing,
  );
  const choices = mode === "auto" && routes.length > 1 ? routeChoices(routes) : undefined;
  const fastest = choices ? choices.fastest : fastestIndex(routes);
  const times = route?.legTimesS;
  const legs = useMemo<LegLabel[]>(() => {
    if (routeStatus !== "ready" || waypoints.length < 3 || times?.length !== waypoints.length - 1)
      return [];
    // Every stop is a break in the request, even on a loop that visits a place twice.
    return times.map((seconds, i) => {
      const from = waypoints[i];
      const destination = waypoints[i + 1]?.name ?? "";
      if (!from || !seconds) return { destination };
      return {
        destination,
        durationFrom: t("legDurationFrom", { duration: formatDuration(seconds), from: from.name }),
      };
    });
  }, [routeStatus, times, waypoints]);
  const { onRoute: incidents, avoided, planned, plannedFailed } = useRouteIncidents(route);
  const detour = selectedRoute === 0 ? avoided[0] : undefined;
  const simulated = new URLSearchParams(window.location.search).has("simulate");
  const { itineraries } = state;
  const shape = route?.shape;
  const warningPoints = useMemo(() => (shape ? samplesAlong(shape) : []), [shape]);
  const stops = useMemo(() => stopsToReach(waypoints), [waypoints]);
  // The summary shows the largest gap. The last step needs the destination's own gap.
  const gaps = route ? missedStops(route, stops) : [];
  const endGap = gaps.find((gap) => gap.index === stops.length - 1);
  // A refresh can give "Your location" a new position while the old route is still shown.
  const endNote =
    routeStatus === "loading" && waypoints.at(-1)?.isMyLocation
      ? t("routeEnd")
      : endGap && t("routeEndsShort", { distance: formatDistance(endGap.meters) });
  const compared = routes[choices?.fastest ?? 0];
  const current = useMemo((): ModeTime | undefined => {
    // During a refresh the old route can still start at the previous GPS position.
    if (routeStatus !== "ready") return;
    if (mode === "transit") return shortest(itineraries);
    if (!compared) return;
    return { seconds: compared.timeS, missed: missedStops(compared, stops).map((m) => m.index) };
  }, [routeStatus, mode, itineraries, compared, stops]);
  const durations = useModeDurations(
    following ? undefined : waypoints,
    options,
    transitTime,
    mode,
    current,
    state.routeAttempt,
  );
  // MOTIS ignores any intermediate stops left over from driving (RouteController).
  const tripStops = mode === "transit" ? [waypoints[0], waypoints.at(-1)] : waypoints;
  const noRoute = routeStatus === "no-route" || (routeStatus === "too-far" && mode !== "transit");
  const countryAt = useCountryAt(mode === "transit" || noRoute);
  const stopsAt = tripStops.flatMap((w) => (w ? [w.lngLat] : []));
  const closedArea = useInClosedArea(noRoute, stopsAt);
  const uncovered =
    mode === "transit" && countryAt ? outsideTransitCoverage(stopsAt, countryAt) : undefined;
  const partly =
    mode === "transit" && countryAt && !uncovered
      ? partialTransitCoverage(stopsAt, countryAt)
      : undefined;
  // the router has no roads beyond the region: say so rather than "too far"
  const unserved = noRoute ? unservedCountry(stopsAt, countryAt) : undefined;
  const outside = unserved
    ? t("outsideRegion", { country: nameOf(unserved) })
    : noRoute && (closedArea || stopsAt.some((p) => !inCountries(p)))
      ? t("outsideRoutingArea")
      : undefined;
  // the service has answered (only then there are cursors) and leaves out the trips that have gone
  const tooLate =
    !!state.transitCursors &&
    transitTime.arriveBy &&
    (transitTime.time ?? 0) > state.transitRequestedAt;
  // along a GPX track the other modes' times would be for the direct route
  const failed = routeStatus === "error" || routeStatus === "no-route" || routeStatus === "too-far";
  const modeTimes: Partial<Record<TravelMode, ModeTime | null>> = following
    ? routes[0]
      ? { [mode]: { seconds: routes[0].timeS } }
      : {}
    : { ...durations, ...(failed ? { [mode]: null } : {}) };
  function timeOf(tab: TravelMode) {
    const time = modeTimes[tab];
    if (time === undefined) return "\u00a0";
    if (time === null) return "–";
    // A round trip's generated points only shape the loop.
    return time.missed?.some((i) => stops[i]) ? t("modePartWay") : formatDuration(time.seconds);
  }
  const electric = mode === "auto" && options.vehicle === "car" && options.evRangeKm > 0;
  const { trip, onHeights } = useTripUse(electric ? route : undefined);
  const hikeDifficulty =
    mode === "pedestrian" && !options.wheelchair && options.walkType === "hike"
      ? options.hikeDifficulty
      : undefined;
  const breakdown = useRoadBreakdown(route, hikeDifficulty, onHeights);
  // T2 is the first mountain hiking grade. It describes the terrain, not bicycle access.
  const bikeGrade =
    mode === "bicycle" && route?.costing === "bicycle" ? (breakdown?.hardestSac ?? 0) : 0;
  const mountainPath = bikeGrade >= 2 && bikeGrade <= 6;
  const energy = useMemo(
    () =>
      mode === "auto" && routeStatus === "ready"
        ? routeEnergy(routes, selectedRoute, options, trip?.use)
        : undefined,
    [mode, routeStatus, routes, selectedRoute, options, trip],
  );
  const saving = energy?.saving;
  // a walk or ride with an Outing starts when the Outing's Approach arrives, not now: its card
  // says when, so the summary leaves "Arrival" out
  const outingRoute = state.outing && (mode === "pedestrian" || mode === "bicycle");
  // Share the same location fix between the time field and the plan.
  const home = useOutingHome(state.outing, !!route);
  // (a walk or ride leaves now, whatever time was chosen for the car)
  const visits = waypoints.map((w) => w?.visit ?? null);
  const when = { ...(mode === "auto" ? transitTime : { arriveBy: false }), visits };
  const timed =
    route && routeStatus === "ready" && !outingRoute && times?.length === waypoints.length - 1;
  const now = useRouteClock(!!route && !outingRoute && route.departAt === undefined);
  const departure = route?.departAt ?? now;
  const stopTimes = timed ? routeTimes(route, when, now) : undefined;
  const stayS = waitedS(stopTimes ?? []);
  const arrival =
    route && !outingRoute
      ? (stopTimes?.at(-1)?.arrive ?? departure + route.timeS * 1000)
      : undefined;
  // each end on its own clock: Germany to Finland arrives on Finnish time
  const zoneAt = useZoneAt();
  const [startZone, endZone] = [shape?.[0], shape?.at(-1)].map((p) =>
    p ? zoneAt(p) : REGION_TIME_ZONE,
  ) as [string, string];
  const overnight = arrival !== undefined && !sameDay([departure, startZone], [arrival, endZone]);
  // Dated times need room to wrap beside Start, even with alternatives.
  const compact = routes.length > 1 && !overnight;

  // the car tab says what drives: "Truck" with truck routing on
  const modeLabel = (mode: TravelMode, label: (typeof MODES)[number]["label"]) => {
    const vehicle = VEHICLES.find((v) => v.id === options.vehicle);
    return mode === "auto" && vehicle && options.vehicle !== "car" ? t(vehicle.short) : t(label);
  };

  // after every hook: the panel stays mounted while the rentals are shown
  if (state.gpxPreview) return <TrackPreview tracks={state.gpxPreview} />;
  if (state.rentals) {
    return (
      <>
        <RentalResults />
        <LiveShare onlyActive />
      </>
    );
  }

  if (state.following) {
    return (
      <>
        {/* (another way is another trip: what they said about the last one is over) */}
        <Following key={state.following.trip.id} {...state.following} />
        <LiveShare onlyActive />
      </>
    );
  }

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
          const next =
            MODES[(index + (direction === "rtl" ? -step : step) + MODES.length) % MODES.length];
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
            <span className="mode-time">{timeOf(m.mode)}</span>
          </button>
        ))}
      </div>

      <Waypoints optimize={<OptimizeStops />} legs={legs} />
      {mode !== "transit" && !state.outing && !following ? (
        <StopTimes waypoints={waypoints} times={stopTimes} day={when.time ?? now} />
      ) : null}

      <RouteToolbar outingHome={home.place?.lngLat} />
      {/* a running share can always be stopped here; with a route it sits with the route's
          actions instead, where it was started */}
      {route || mode === "transit" ? null : <LiveShare onlyActive />}

      {routeStatus === "loading" ? (
        <p className="status" role="status">
          {t("routing")}
        </p>
      ) : null}
      {/* only street routes have a distance limit (Valhalla's error 154) */}
      {routeStatus === "too-far" && mode !== "transit" ? (
        <p className="status error" role="alert">
          {outside ??
            t("routeTooFar", {
              distance: formatDistance(state.tooFarM ?? routeLimitM(mode, options)),
            })}
        </p>
      ) : null}
      {routeStatus === "no-route" ? (
        <p className="status error" role="alert">
          {outside ??
            (uncovered
              ? t("transitNotIn", { country: nameOf(uncovered) })
              : t(tooLate ? "transitNoneInTime" : "noRoute"))}
        </p>
      ) : null}
      {routeStatus === "error" ? (
        <p className="status error" role="alert">
          <RouteErrorText
            message={
              state.tooManyRequests
                ? "tooManyRequests"
                : mode === "transit"
                  ? state.transitBusy
                    ? "transitBusy"
                    : "transitError"
                  : "routeError"
            }
          />{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {t("tryAgain")}
          </button>
        </p>
      ) : null}

      {mode === "transit" && routeStatus !== "no-route" && uncovered ? (
        // some trains from the neighbours' feeds may show: say that the country's own lines are
        // missing
        <p className="fact info">
          <Icon name="info" size={16} />
          <span>{t("transitPartlyIn", { country: nameOf(uncovered) })}</span>
        </p>
      ) : null}
      {mode === "transit" &&
      state.noTimetable &&
      (routeStatus === "ready" || routeStatus === "no-route") ? (
        <p className="fact info" role="status">
          <Icon name="info" size={16} />
          <span>
            {t("noTimetableNear", {
              date: formatDate(Date.parse(state.noTimetable.from), "UTC"),
            })}
          </span>
        </p>
      ) : null}
      {partly && (routeStatus === "ready" || routeStatus === "no-route") ? (
        <p className="fact info">
          <Icon name="info" size={16} />
          <span>{t(TRANSIT_GAP_TEXTS[partly.gap], { country: nameOf(partly.country) })}</span>
        </p>
      ) : null}
      {mode === "transit" ? (
        <TransitResults
          actions={
            <>
              <PinRoute />
              <LiveShareSection />
            </>
          }
        />
      ) : null}

      {/* one route: its summary below says it all */}
      {routes.length > 1 ? (
        <ul className="route-list">
          {routes.map((r, i) => (
            <li key={r.id}>
              <button
                type="button"
                className={`route-option${i === selectedRoute ? " selected" : ""}`}
                aria-pressed={i === selectedRoute}
                onClick={() => dispatch({ type: "selectRoute", index: i })}
              >
                <span className="route-time">{formatDuration(r.timeS)}</span>
                <span className="route-distance">{formatDistance(r.lengthM)}</span>
                {energy?.tenths[i] || r.via.length ? (
                  <span className="route-via">
                    {energy?.tenths[i]
                      ? t(electric ? "energyKwh" : "energyLitres", {
                          n: formatDecimal(energy.tenths[i] / 10),
                        })
                      : null}
                    {energy?.tenths[i] && r.via.length ? " · " : null}
                    {r.via.length ? t("viaRoads", { roads: viaNames(r) }) : null}
                  </span>
                ) : null}
                {sunAlong.sun[i] ? (
                  <span className="route-via">{sunText(sunAlong.sun[i])}</span>
                ) : null}
                {saving?.index === i ? (
                  <span className="route-via fact ok">
                    <Icon name="eco" size={16} />
                    <span>
                      {t(electric ? "lessKwh" : "lessLitres", { n: formatDecimal(saving.less) })}
                      {" · "}
                      {saving.minutesExtra === 0
                        ? t("sameDriveTime")
                        : t(saving.minutesExtra < 0 ? "driveFaster" : "driveSlower", {
                            min: Math.abs(saving.minutesExtra),
                          })}
                    </span>
                  </span>
                ) : null}
                {r.crossesBorder ? <BorderNotice /> : null}
                {i === fastest || i === choices?.shortest || r.hasToll || r.hasFerry ? (
                  <span className="route-badges">
                    {i === fastest ? <span className="badge">{t("fastest")}</span> : null}
                    {i === choices?.shortest ? (
                      <span className="badge">{t("shortest")}</span>
                    ) : null}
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
        <>
          <StickySummary>
            <div className="route-summary-text">
              {/* several routes: the list above says it on screen; a printout has no list */}
              <span className={`route-summary-main${compact ? " print-only" : ""}`}>
                <strong>{formatDuration(route.timeS)}</strong>
                <span className="muted">{formatDistance(route.lengthM)}</span>
              </span>
              {arrival ? (
                <span className={compact ? "route-summary-main one-line" : "muted"}>
                  <span>
                    {route.departAt === undefined
                      ? t("arriveAround", {
                          time: overnight
                            ? formatDateTimeAt(arrival, endZone)
                            : formatTimeAt(arrival, endZone),
                        })
                      : formatSpan(
                          [route.departAt, startZone],
                          [arrival, endZone],
                          stayS || overnight ? " – " : "–",
                        )}
                    {stayS >= 60 ? ` · ${t("atStops", { duration: formatDuration(stayS) })}` : null}
                  </span>
                  {/* several routes, the list scrolled away: which one Start is for. Drawn
                      before the time, left out where both don't fit on the line (the bar
                      mustn't change height when it sticks) */}
                  {compact ? (
                    <span className="stuck-only">
                      {formatDuration(route.timeS)} <span aria-hidden>·</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
              {trip && needsCharging(trip.use, batteryOf(options)) ? (
                <span className="muted small">{t("evDrivingOnly")}</span>
              ) : null}
              {routes.length === 1 && route.via.length ? (
                <span className="muted route-summary-via">
                  {t("viaRoads", { roads: viaNames(route) })}
                </span>
              ) : null}
              {routes.length === 1 && sunAlong.sun[0] ? (
                <span className="muted route-summary-via">{sunText(sunAlong.sun[0])}</span>
              ) : null}
              {detour ? (
                <span className="route-detour">
                  <AvoidedClosure event={detour} />
                </span>
              ) : null}
              {/* a trip planned from elsewhere: Start guides from where the device is, not from
                  there (a simulated drive does start there). Beside Start, also while it sticks */}
              {waypoints[0] && !waypoints[0].isMyLocation && !simulated && !following ? (
                <span className="muted start-from-here">
                  {t("startsFromHere", { from: waypoints[0].name })}
                </span>
              ) : null}
              {routeStatus === "ready" && mode === "pedestrian" && options.wheelchair
                ? route.wheelchairEnds?.map((i) => (
                    <p key={i} className="fact info small">
                      <Icon name="wheelchair" size={16} />
                      <span>
                        {t("wheelchairNearbyPath", { name: waypoints[i]?.name ?? t("myLocation") })}
                      </span>
                    </p>
                  ))
                : null}
              {/* beside the time it is about. On refresh the new GPS fix can arrive while the old
                  route is still shown. */}
              {routeStatus === "ready" && gaps[0] ? (
                <MissedStopNote
                  route={route}
                  missed={gaps[0]}
                  lastIndex={stops.length - 1}
                  hike={hikeDifficulty !== undefined && hikeDifficulty < 6}
                />
              ) : null}
              {mountainPath ? (
                <p className="fact bad small" role="alert">
                  <Icon name="mountain" size={16} />
                  <span>{t("bikeMountainPath", { level: sacLabel(bikeGrade) })}</span>
                </p>
              ) : null}
              {route.crossesBorder ? <BorderNotice /> : null}
              {routes.length === 1 && (route.hasToll || route.hasFerry) ? (
                <span className="route-badges">
                  {route.hasToll ? (
                    <span className="badge neutral">{t("routeHasToll")}</span>
                  ) : null}
                  {route.hasFerry ? (
                    <span className="badge neutral">{t("routeHasFerry")}</span>
                  ) : null}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="action primary start-button"
              onClick={() =>
                dispatch({
                  type: "startNavigation",
                  charging: trip && chargingVisits(waypoints, route, options, trip),
                })
              }
            >
              <Icon name="navigation" />
              <span>{t("start")}</span>
            </button>
          </StickySummary>
          {following && state.track?.stageName && mode === "pedestrian" ? (
            <div>
              <strong>{state.track.stageName}</strong>
              <p className="hint">{t("hikesStopToStop")}</p>
            </div>
          ) : null}
          {state.outing && (mode === "pedestrian" || mode === "bicycle") ? (
            <OutingCard
              outing={state.outing}
              home={home}
              route={route}
              mode={mode}
              options={options}
              when={transitTime}
            />
          ) : null}
          <div className="route-details">
            <RouteActions
              route={route}
              following={following}
              alternative={selectedRoute !== (choices?.fastest ?? 0)}
              waypoints={waypoints.filter((w): w is Place => !!w)}
            />
            {sunAlong.credit ? <SunNote credit={sunAlong.credit} /> : null}
            <div className="route-facts">
              <TrafficSummary route={route} detour={!!detour} />
              {mode === "auto" &&
              arrival !== undefined &&
              routeStatus === "ready" &&
              !following &&
              !route.timeRestricted &&
              !route.passesClosure &&
              !route.trafficIncomplete &&
              !options.avoidPlanned &&
              !visits.slice(1, -1).some(isFixed) &&
              routeSpeed(mode, options) === undefined ? (
                <DepartureComparison
                  key={`${routeRequestKey(state)}:${route.departAt ?? "now"}`}
                  route={route}
                  start={[departure, startZone]}
                  end={[arrival, endZone]}
                />
              ) : null}
              {mode === "auto" && options.vehicle !== "truck" ? (
                <EnergyLine route={route} options={options} trip={trip} />
              ) : null}
              {trip ? (
                <EvStops
                  route={route}
                  options={options}
                  trip={trip}
                  departure={stopTimes?.[0]?.leave}
                />
              ) : null}
              {mode === "pedestrian" && options.wheelchair && hasSteps(route) ? (
                <p className="fact bad">
                  <Icon name="wheelchair" size={16} />
                  <span>{t("wheelchairSteps")}</span>
                </p>
              ) : null}
              {/* the router knows steps, but no kerbs, widths or slopes (docs/accessibility.md) */}
              {mode === "pedestrian" && options.wheelchair ? (
                <p className="fact info">
                  <Icon name="warning" size={16} />
                  <span>{t("wheelchairUnchecked")}</span>
                </p>
              ) : null}
              <WeatherWarnings points={warningPoints} />
              {mode === "auto" ? <RouteZones route={route} vehicle={options.vehicle} /> : null}
              {mode === "auto" && route.timeRestricted ? (
                <p className="fact info">
                  <Icon name="clock" size={16} />
                  <span>{t("routeTimeRestricted")}</span>
                </p>
              ) : null}
              {mode === "auto" && route.passesClosure ? (
                <p className="fact bad">
                  <Icon name="warning" size={16} />
                  <span>{t("routePassesClosure")}</span>
                </p>
              ) : null}
              {mode === "auto" && options.avoidHighways && route.hasHighway ? (
                // Valhalla treats "avoid" as a strong preference, not a ban
                <p className="fact info">
                  <Icon name="info" size={16} />
                  <span>{t("routeUsesMotorway")}</span>
                </p>
              ) : null}
              {detour && avoided.length > 1 ? (
                <ul className="avoided-closures">
                  {avoided.slice(1, 3).map((e) => (
                    <li key={e.id}>
                      <Icon name="warning" size={16} />
                      <AvoidedClosure event={e} />
                    </li>
                  ))}
                </ul>
              ) : null}
              {incidents.length ? (
                <details className="route-incidents">
                  <summary>
                    <Icon name="warning" size={16} />
                    <span>{tn("trafficIncidentsOnRoute", incidents.length)}</span>
                  </summary>
                  <ul>
                    {incidents.map((e) => (
                      <li key={e.id}>
                        <strong>{eventTitle(e)}</strong>
                        {e.direction ? <span className="muted"> · {e.direction}</span> : null}
                        {e.delayMinutes ? (
                          <span> · {t("delay", { min: e.delayMinutes })}</span>
                        ) : null}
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
                  incomplete={!!route.plannedLookupFailed || !!plannedFailed}
                />
              ) : null}
            </div>
            <ElevationChart route={route} />
            <RoadBreakdownChart
              route={route}
              data={breakdown}
              showDifficulty={hikeDifficulty !== undefined || mountainPath}
            />
            <AlongRoute route={route} />
            <Maneuvers
              maneuvers={route.maneuvers}
              shape={route.shape}
              legs={legs}
              endNote={endNote}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

/** How far below the top of the panel's scrolled part an element is. */
function topInList(el: Element): number {
  const list = el.closest(".panel-body");
  return el.getBoundingClientRect().top - (list?.getBoundingClientRect().top ?? 0);
}

function Arrival({ leg }: { leg: LegLabel | undefined }) {
  if (!leg) return null;
  return (
    <span className="arrival">
      <strong>
        <bdi>{leg.destination}</bdi>
      </strong>
      {leg.durationFrom ? <span className="leg-duration">{leg.durationFrom}</span> : null}
    </span>
  );
}

/** "A2, Ерменски пат (Ermenski pat)" */
function viaNames({ via, countries, roadCountries }: Route) {
  const country = countries?.length === 1 ? countries[0] : undefined;
  return via.map((name) => bothScripts(name, roadCountries?.[name] ?? country)).join(", ");
}

// Road labels, traffic and mode times update separately. The instructions stay the same.
const Maneuvers = memo(function Maneuvers({
  maneuvers,
  shape,
  legs,
  endNote,
}: Pick<Route, "maneuvers" | "shape"> & { legs: LegLabel[]; endNote?: string }) {
  const { formatManeuverDistance } = useDistances();
  const map = useMap();
  const last = maneuvers.at(-1);
  const shortEnd = last && isArrival(last.type) ? endNote : undefined;
  const [preview, setPreview] = useState<{
    index: number;
    button: HTMLButtonElement;
    top: number;
    panel: Element;
    maneuvers: Route["maneuvers"];
  }>();
  if (preview && preview.maneuvers !== maneuvers) setPreview(undefined);
  return (
    <>
      <ol className="maneuvers">
        {maneuvers.map((m, index) => (
          <li key={`${m.beginShapeIndex}-${m.endShapeIndex}-${m.type}`}>
            <button
              type="button"
              disabled={!map || !shape[m.beginShapeIndex]}
              onClick={(event) => {
                const button = event.currentTarget;
                const panel = button.closest(".directions-panel");
                const top = topInList(button);
                if (panel) setPreview({ index, button, top, panel, maneuvers });
              }}
            >
              <Icon name={maneuverIcon(m)} />
              <span>
                {/* Valhalla's language, English in an Arabic UI: its own direction */}
                {shortEnd && index === maneuvers.length - 1 ? (
                  <bdi>{shortEnd}</bdi>
                ) : (
                  <bdi lang={speechLanguage}>
                    {withOneLanguage(m.instruction, m.streetNames, speechLanguage)}
                  </bdi>
                )}
                {isArrival(m.type) ? <Arrival leg={legs[(m.stop ?? legs.length) - 1]} /> : null}
                {m.sign?.exitNumber || m.sign?.branch.length ? (
                  <span className="maneuver-sign">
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
                  </span>
                ) : null}
                {m.lengthM > 0 ? (
                  <span className="muted">{formatManeuverDistance(m.lengthM)}</span>
                ) : null}
              </span>
              <Icon name="chevron-right" size={16} />
            </button>
          </li>
        ))}
      </ol>
      {preview &&
        map &&
        createPortal(
          <TurnPreview
            map={map}
            shape={shape}
            maneuvers={maneuvers}
            endNote={shortEnd}
            initial={preview.index}
            onClose={() => {
              setPreview(undefined);
              requestAnimationFrame(() => {
                // Alternatives found meanwhile push the hidden list down: put the row back.
                const { button, top } = preview;
                button.closest(".panel-body")?.scrollBy(0, topInList(button) - top);
                button.focus({ preventScroll: true });
              });
            }}
          />,
          preview.panel,
        )}
    </>
  );
});
