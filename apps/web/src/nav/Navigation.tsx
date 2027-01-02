import type * as maplibregl from "maplibre-gl";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { maneuverIcon } from "../directions/maneuvers.ts";
import { showTraveled } from "../directions/RouteLayer.tsx";
import {
  fetchRouteDetails,
  type Lane,
  laneIcon,
  type RouteDetails,
  speedLimitAt,
} from "../directions/routeDetails.ts";
import { MISSED_STOP_M } from "../directions/trace.ts";
import {
  isArrival,
  isMotorised,
  type Maneuver,
  type ManeuverSign,
  mphAt,
  type Route,
} from "../directions/valhalla.ts";
import { timesAhead } from "../directions/visits.ts";
import { loadedNav } from "../engine/core.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDuration, formatTime, isElsewhere } from "../lib/format.ts";
import { bboxOf, bearingDeg, cumulative, distanceM, type LngLat, pointAlong } from "../lib/geo.ts";
import { direction, speechLanguage, t, tSpeech } from "../lib/i18n.ts";
import { toMph } from "../lib/roadRules.ts";
import { useStored, writeStored } from "../lib/storage.ts";
import { useZoneAt } from "../lib/zone.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { BASEMAP_SOURCE, OVERLAY_SOURCE } from "../map/style.ts";
import { ArrivalRating } from "../place/ArrivalRating.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { useRouteIncidents } from "../traffic/useRouteIncidents.ts";
import { Icon } from "../ui/Icon.tsx";
import { sideBySideNavigation } from "../ui/layout.ts";
import { MapControls } from "../ui/MapControls.tsx";
import { DriveSearch } from "./DriveSearch.tsx";
import "./drive3d.css";
import "./notices.css";
import "./steps.css";
import "./tripBar.css";
import { driveCamera, useTurnArrow } from "./drive3d.ts";
import { type GpsProblem, gpsLost, STANDING_MPS, usablePosition } from "./gps.ts";
import {
  type Fix,
  type Guidance,
  type Guide,
  type GuideInput,
  type Handover,
  useGuide,
} from "./guide.ts";
import { useOldGuide } from "./oldGuide.ts";
import { wayBack } from "./oldRoute.ts";
import { positionIcons } from "./positionIcons.ts";
import {
  STOP_APPROACH_M,
  STOP_NEAR_M,
  STOP_REACHED_M,
  type TraveledLine,
  traveledLine,
} from "./progress.ts";
import { type RideFrame, ride, tunnelRide } from "./ride.ts";
import { sharedRules } from "./rules.ts";
import { useStreetScene } from "./streetScene.ts";
import { routeWarning } from "./traffic.ts";
import { speak, useVoice, useVoiceMode, voiceModes } from "./voice.ts";
import { LANDMARK_FILTER, withOneLanguage } from "./wording.ts";

const OFF_ROUTE_M = 50;
/** "End" this close to the destination still remembers where the car is parked. */
const PARK_ON_END_M = 300;
/** Traffic reports on the route are looked up again this often while driving. */
const INCIDENTS_REFRESH_MS = 120_000;

// The router may name a side of the road, and join the arrival to the previous turn's
// spoken prompt. Its alert says just that turn, with the names prepared for speech.
function guidanceSteps(route: Route): Guidance {
  if (!isArrival(route.maneuvers.at(-1)?.type ?? 0)) return route;
  const last = route.maneuvers.length - 1;
  const maneuvers = route.maneuvers.map((step, i) => {
    if (i === last - 1) return { ...step, verbalPre: step.verbalAlert ?? step.instruction };
    if (i !== last) return step;
    const end = { ...step, type: 4, instruction: tSpeech("routeEnd") };
    delete end.verbalPre;
    delete end.verbalAlert;
    return end;
  });
  return { ...route, maneuvers };
}

function useGuidance(selected: Route | undefined, endsShort: boolean): Guidance | undefined {
  // biome-ignore lint/correctness/useExhaustiveDependencies: compare only the fields of Guidance
  return useMemo(
    () => (selected && endsShort ? guidanceSteps(selected) : selected),
    [
      endsShort,
      selected?.id,
      selected?.shape,
      selected?.maneuvers,
      selected?.timeS,
      selected?.legTimesS,
      selected?.lengthM,
      selected?.costing,
      selected?.mph,
      selected?.departAt,
      selected?.timeRestricted,
      selected?.passesClosure,
      selected?.trafficIncomplete,
    ],
  );
}

/** Within this of a turn, a named POI of a landmark kind is worth mentioning. */
const LANDMARK_M = 40;

function findLandmark(
  map: maplibregl.Map | null,
  route: Guidance | undefined,
  nextIndex: number | undefined,
): string | undefined {
  const m = route && nextIndex !== undefined ? route.maneuvers[nextIndex] : undefined;
  const at = m && route?.shape[m.beginShapeIndex];
  // not for the start, and not again at a roundabout's exit (right by its entrance)
  if (!map || !m || !at || isArrival(m.type) || [1, 2, 3, 27].includes(m.type)) return undefined;
  let best: { name: string; d: number } | undefined;
  // Discard other kinds in the vector tiles, before making GeoJSON for each POI. The
  // basemap's POIs and ours (`pois_extra`: pharmacies and hospitals tagged only
  // `healthcare=*`), both in a source layer called "pois".
  const features = [BASEMAP_SOURCE, OVERLAY_SOURCE].flatMap((source) =>
    map.getSource(source)
      ? map.querySourceFeatures(source, {
          sourceLayer: "pois",
          filter: LANDMARK_FILTER,
          validate: false, // constant filter, checked by wording.test.ts
        })
      : [],
  );
  for (const f of features) {
    const label = f.properties.name;
    if (typeof label !== "string" || !label) continue;
    if (f.geometry.type !== "Point") continue;
    const d = distanceM(f.geometry.coordinates as LngLat, at);
    if (d <= LANDMARK_M && (!best || d < best.d)) best = { name: label, d };
  }
  return best?.name;
}

function useLandmark(
  map: maplibregl.Map | null,
  route: Guidance | undefined,
  nextIndex: number | undefined,
): string | undefined {
  const [name, setName] = useState<string>();
  useEffect(() => {
    setName(undefined);
    if (!map || !route || nextIndex === undefined) return;
    const find = () => setName(findLandmark(map, route, nextIndex));
    find();
    // the tiles around the turn may still be loading
    map.once("idle", find);
    return () => {
      map.off("idle", find);
    };
  }, [map, route, nextIndex]);
  return name;
}

/**
 * Simulated GPS along the route (`?simulate=1`). With `?simulate=offroute` the simulated car
 * leaves the route once — 150 m sideways from the 6th second on — to test rerouting; after the
 * reroute it follows the new route.
 */
function useSimulatedPosition(
  route: Guidance | undefined,
  enabled: boolean,
  offRoute: boolean,
  onFix: (fix: Fix) => void,
) {
  const cb = useRef(onFix);
  cb.current = onFix;
  const detourDone = useRef(false);
  // Comparison time and road names can arrive during the drive. Keep the same clock.
  const { shape, lengthM, timeS } = route ?? {};
  useEffect(() => {
    if (!enabled || !shape || lengthM === undefined || timeS === undefined) return;
    const cum = cumulative(shape);
    const total = cum[cum.length - 1] ?? 0;
    const speedup = 4;
    const avgSpeed = lengthM / Math.max(1, timeS);
    let along = 0;
    let tick = 0;
    const detour = offRoute && !detourDone.current;
    const timer = setInterval(() => {
      tick++;
      along = Math.min(total, along + avgSpeed * speedup);
      const { point } = pointAlong(shape, cum, along);
      if (detour && tick >= 6) {
        detourDone.current = true;
        // 150 m east of the route — well beyond the 50 m off-route threshold
        const dLon = 150 / (111_320 * Math.cos((point[1] * Math.PI) / 180));
        cb.current({
          takenMs: Date.now(),
          lngLat: [point[0] + dLon, point[1]],
          speedMps: avgSpeed,
          accuracyM: 5,
        });
        return;
      }
      cb.current({ takenMs: Date.now(), lngLat: point, speedMps: avgSpeed, accuracyM: 5 });
      if (along >= total) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [shape, lengthM, timeS, enabled, offRoute]);
}

function useGeolocation(
  enabled: boolean,
  onFix: (fix: Fix) => void,
): { problem: GpsProblem | undefined; retry: () => void } {
  const cb = useRef(onFix);
  cb.current = onFix;
  const [problem, setProblem] = useState<GpsProblem>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // "Try again" has no position yet: the one from before the problem stays unused until
    // the browser brings a new one
    setProblem(enabled && attempt > 0 ? "waiting" : undefined);
    if (!enabled) return;
    if (!navigator.geolocation) {
      setProblem("unavailable");
      return;
    }
    let last = Date.now();
    let lastSpeed: number | undefined;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        // Keep the last good turn. Even a high-accuracy watch may send a cell-tower position.
        if (!usablePosition(pos.coords.accuracy, now - pos.timestamp)) {
          setProblem("waiting");
          return;
        }
        last = now;
        lastSpeed = pos.coords.speed ?? undefined;
        setProblem(undefined);
        cb.current({
          takenMs: pos.timestamp,
          lngLat: [pos.coords.longitude, pos.coords.latitude],
          ...(pos.coords.speed !== null ? { speedMps: pos.coords.speed } : {}),
          accuracyM: pos.coords.accuracy,
          // (null, or NaN while standing)
          ...(Number.isFinite(pos.coords.heading)
            ? { bearingDeg: pos.coords.heading as number }
            : {}),
        });
      },
      (err) => {
        // (no `timeout` is asked for: a gap is the check's below, which knows a car standing)
        if (err.code === err.TIMEOUT) return;
        setProblem(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable");
      },
      { enableHighAccuracy: true, maximumAge: 1000 },
    );
    // no fix for a while (tunnel, indoors, a phone that hasn't found satellites yet)
    const check = setInterval(() => {
      // in the background the browser sends no positions: that gap is no lost signal (and a
      // car standing when the page comes back would get none to clear it)
      if (document.hidden) return;
      if (gpsLost(Date.now() - last, lastSpeed)) setProblem((p) => p ?? "waiting");
    }, 5000);
    // … and back on the page the gap starts now, not with the last position before it
    const onVisible = () => {
      if (!document.hidden) last = Math.max(last, Date.now());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      navigator.geolocation.clearWatch(id);
      clearInterval(check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, attempt]);
  return { problem, retry: () => setAttempt((n) => n + 1) };
}

/** Keeps the screen on; the browser drops the lock when the tab is hidden, so take it again. */
function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let done = false;
    const take = () => {
      if (done || document.hidden || (lock && !lock.released)) return;
      navigator.wakeLock
        ?.request("screen")
        .then((l) => {
          if (done) void l.release();
          else lock = l;
        })
        .catch(() => {});
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release();
    };
  }, []);
}

/** Speed limits + lanes for the route being navigated (motorised modes only). */
function useRouteDetails(route: Guidance | undefined): RouteDetails | undefined {
  // A late route label or comparison time doesn't change the roads the router must match.
  const { shape, costing, maneuvers, mph } = route ?? {};
  const trace = useMemo(
    () =>
      shape && maneuvers && costing && isMotorised(costing)
        ? { shape, costing, maneuvers, ...(mph && { mph }) }
        : undefined,
    [shape, costing, maneuvers, mph],
  );
  const [result, setResult] = useState<{ trace: typeof trace; details: RouteDetails }>();
  useEffect(() => {
    if (!trace) return;
    const controller = new AbortController();
    const publish = (details: RouteDetails) => {
      if (!controller.signal.aborted) setResult({ trace, details });
    };
    // The road markings come with the lanes: both decide what is painted.
    fetchRouteDetails(trace, controller.signal, (speedLimits, tunnels) =>
      publish({ speedLimits, tunnels, streets: [], lanes: new Map() }),
    )
      .then(publish)
      .catch(() => {});
    return () => controller.abort();
  }, [trace]);
  // Even the first render after a reroute (before effect cleanup) needs the new road's signs.
  return result?.trace === trace ? result?.details : undefined;
}

/** "Exit 16 · A 3 A 4 · Oberhausen / Frankfurt" under the instruction. */
function SignLine({ sign }: { sign: ManeuverSign }) {
  return (
    <div className="nav-sign">
      {sign.exitNumber ? (
        <span className="exit-number">{t("exitNumber", { n: sign.exitNumber })}</span>
      ) : null}
      {sign.branch.map((b) => (
        <span key={b} className="road-shield">
          {b}
        </span>
      ))}
      {sign.toward.length ? <span className="toward">{sign.toward.join(" / ")}</span> : null}
    </div>
  );
}

/** Keep guidance mounted. The dialog leaves with its button when the turn is no longer live. */
function NavigationSteps({
  maneuvers,
  nextIndex,
  distanceToNext,
  eta,
}: Pick<Route, "maneuvers"> & { nextIndex: number; distanceToNext: number; eta: ReactNode }) {
  const { formatDistance, formatManeuverDistance } = useDistances();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open]);
  // Like progress.next, fall back to the last maneuver at the end of the shape.
  const first = nextIndex < 0 ? maneuvers.length - 1 : nextIndex;
  return (
    <>
      <button
        type="button"
        className="nav-steps"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t("navSteps")}
      </button>
      {/* Keep the list out of the banner's live region. Only the next turn is announced. */}
      {open &&
        createPortal(
          <dialog
            ref={ref}
            className="nav-steps-dialog"
            aria-labelledby="nav-steps-title"
            onClose={() => setOpen(false)}
          >
            <header>
              <button
                type="button"
                className="icon-button"
                aria-label={t("back")}
                onClick={() => ref.current?.close()}
              >
                <Icon name="back" />
              </button>
              <h2 id="nav-steps-title">{t("navSteps")}</h2>
              <strong>{eta}</strong>
            </header>
            <ol className="maneuvers">
              {maneuvers.slice(first).map((m, offset) => {
                // Valhalla lengths run from a maneuver to the one after it.
                const previous = offset > 0 ? maneuvers[first + offset - 1] : undefined;
                return (
                  <li key={`${m.beginShapeIndex}-${m.endShapeIndex}-${m.type}`}>
                    <Icon name={maneuverIcon(m)} />
                    <div>
                      <strong>
                        {previous
                          ? formatManeuverDistance(previous.lengthM)
                          : formatDistance(distanceToNext)}
                      </strong>
                      <bdi lang={speechLanguage}>
                        {withOneLanguage(m.instruction, m.streetNames, speechLanguage)}
                      </bdi>
                    </div>
                  </li>
                );
              })}
            </ol>
          </dialog>,
          document.body,
        )}
    </>
  );
}

/**
 * Round speed-limit sign + current speed (red when clearly above the limit), both in the unit of
 * the signs at the road, whatever unit distances are shown in.
 */
function SpeedDisplay({
  limit,
  speedMps,
  mph,
}: {
  limit?: number | "none";
  speedMps?: number;
  mph: boolean;
}) {
  const kmh = speedMps !== undefined && speedMps >= 0 ? speedMps * 3.6 : undefined;
  const over = typeof limit === "number" && kmh !== undefined && Math.round(kmh) > limit * 1.05 + 2;
  if (limit === undefined && kmh === undefined) return null;
  const posted = typeof limit === "number" && mph ? toMph(limit) : limit;
  const label = posted !== undefined && t(mph ? "speedLimitMph" : "speedLimit", { speed: posted });
  return (
    <div className="nav-speed">
      {limit === "none" ? (
        <span className="speed-sign none" role="img" aria-label={t("noSpeedLimit")} />
      ) : label ? (
        <span className="speed-sign" role="img" aria-label={label} title={label}>
          {posted}
        </span>
      ) : null}
      {kmh !== undefined ? (
        <span className={`speedometer${over ? " over" : ""}`} title={t("currentSpeed")}>
          <strong>{mph ? toMph(kmh) : Math.round(kmh)}</strong>
          <small>{mph ? "mph" : "km/h"}</small>
        </span>
      ) : null}
    </div>
  );
}

function Lanes({ lanes }: { lanes: Lane[] }) {
  return (
    <div className="nav-lanes" role="img" aria-label={t("lanes")} dir="ltr">
      {lanes.map((lane, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: lanes are positional
          key={i}
          className={`lane${lane.valid ? " valid" : ""}`}
        >
          <Icon name={laneIcon(lane)} size={22} />
        </span>
      ))}
    </div>
  );
}

/** The trace gives lane order at this junction, not surveyed positions of individual
 * lanes. Pin a sign to the junction and keep the vehicle on the snapped route. */
function JunctionSign({
  map,
  at,
  turn,
  lanes,
}: {
  map: maplibregl.Map;
  at: LngLat;
  turn: Maneuver;
  lanes: Lane[] | undefined;
}) {
  const [element] = useState(() => document.createElement("div"));
  useEffect(() => {
    element.className = "junction-sign";
    element.setAttribute("aria-hidden", "true");
    const sign = new gl.Marker({ element, anchor: "bottom", offset: [0, -94] })
      .setLngLat(at)
      .addTo(map);
    // Keep the post on the junction even when the name would cross an
    // edge. Measure the viewport only on resize, never during the pan.
    let width: number;
    const position = () => {
      const x = Math.round(map.project(at).x);
      element.hidden = x < 0 || x > width;
      element.style.setProperty("--sign-x", `${x}px`);
      element.style.setProperty("--sign-space", `${width - x}px`);
    };
    const resize = () => {
      width = map.getContainer().clientWidth;
      position();
    };
    resize();
    map.on("resize", resize);
    map.on("move", position);
    return () => {
      map.off("resize", resize);
      map.off("move", position);
      sign.remove();
    };
  }, [map, at, element]);
  const name = turn.sign?.toward[0] ?? turn.streetNames[0];
  return createPortal(
    <div className="junction-face">
      {name ? (
        <div className="junction-name">
          <Icon name={maneuverIcon(turn)} size={20} />
          <bdi>{name}</bdi>
        </div>
      ) : null}
      {lanes ? <Lanes lanes={lanes} /> : null}
    </div>,
    element,
  );
}

function positionIcon(costing: string, wheelchair: boolean, driving3d: boolean) {
  if (driving3d && costing === "auto") {
    return (
      <svg role="img" aria-label={t("car")} viewBox="0 0 56 56" width="40" height="40">
        <path
          fill="#10284d"
          stroke="#fff"
          strokeWidth="2.5"
          d="M7 43V31L5 28V25L10 24L14 12Q15 7 21 7H35Q41 7 42 12L46 24L51 25V28L49 31V43Q49 48 45 48H40L38 45H18L16 48H11Q7 48 7 43Z"
        />
        <path fill="#237bfa" d="M9 34L16 12Q17 9 22 9H34Q39 9 40 12L47 34V40H9Z" />
        <path fill="#85d7ff" d="M13 25L17 13Q18 11 22 11H34Q38 11 39 13L43 25Q28 21 13 25Z" />
        <path fill="#10284d" d="M14 26Q28 23 42 26L45 33H11ZM17 16L19 12H37L39 16Z" />
        <path fill="#1548b6" d="M9 35H47V42H9Z" />
        <path fill="#ff4d52" d="M9 34L21 35V38H9ZM47 34L35 35V38H47Z" />
        <path fill="#fff" d="M23 38H33V41H23Z" />
      </svg>
    );
  }
  switch (costing) {
    case "bicycle":
      return positionSvg("bike", t("bike"));
    case "pedestrian":
      return wheelchair
        ? positionSvg("wheelchair", t("wheelchair"))
        : positionSvg("walk", t("walk"));
    case "motorcycle":
      return positionSvg("motorcycle", t("vehicleMotorcycle"));
    case "motor_scooter":
      return positionSvg("moped", t("vehicleScooterShort"));
    case "truck":
      return positionSvg("truck", t("vehicleTruckShort"));
    default:
      return positionSvg("car", t("car"));
  }
}

function positionSvg(name: keyof typeof positionIcons, label: string) {
  return (
    <svg role="img" aria-label={label} viewBox="0 0 48 48" width="48" height="48">
      {positionIcons[name].map(({ fill, d, outline }) => (
        <path
          key={fill + d}
          fill={fill}
          d={d}
          stroke={outline ? fill : "none"}
          strokeWidth={4}
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

/** Leave room for the destination pin above its point and the vehicle on either side.
 * On a landscape phone the turn sits beside the map, the trip bar below it. */
function overviewPadding() {
  const banner = document.querySelector(".nav-banner")?.getBoundingClientRect();
  const footer = document.querySelector(".nav-footer")?.getBoundingClientRect();
  const speed = document.querySelector(".nav-speed")?.getBoundingClientRect();
  const side = sideBySideNavigation();
  const height = window.innerHeight;
  const start = side ? (banner?.width ?? 0) + 40 : 32;
  const end = (document.querySelector(".map-controls")?.getBoundingClientRect().width ?? 0) + 44;
  const bottom = Math.min(
    height - Math.min(footer?.top ?? height, speed?.top ?? height) + 32,
    height / 2,
  );
  return {
    // Even a long sign on a short screen must leave a positive area to fit.
    top: Math.min((side ? 0 : (banner?.bottom ?? 0)) + 48, height - bottom - 48),
    bottom,
    ...(direction === "rtl" ? { left: end, right: start } : { left: start, right: end }),
  };
}

/** The trip bar wraps and changes height during a trip. MapLibre's credits and the
 * aerial photo note are outside the navigation overlay, above the same bar. */
function observeTripBar(nav: HTMLElement | null) {
  const app = nav?.closest<HTMLElement>(".app");
  const bar = nav?.querySelector(".nav-footer");
  if (!nav || !bar || !app) return;
  const resize = new ResizeObserver(() => {
    const inset = window.innerHeight - bar.getBoundingClientRect().top;
    app.style.setProperty("--trip-inset", `${inset}px`);
  });
  resize.observe(bar);
  resize.observe(nav);
  return () => {
    resize.disconnect();
    app.style.removeProperty("--trip-inset");
  };
}

interface ChargeForecast {
  shape: LngLat[] | undefined;
  reached: number;
  charge?: { at: LngLat; ms: number; until?: number };
}

interface NavigationProps {
  onDriving3d: (on: boolean) => void;
}

/** With the shared rules if they are there; should they fail on the way, the old ones take over. */
export function Navigation(props: NavigationProps) {
  const [shared, setShared] = useState(() => sharedRules() && !!loadedNav());
  const [handover, setHandover] = useState<Handover>();
  const askedAbout = useRef<string>(undefined);
  // The break can outlast a route change or a switch to the old rules.
  const forecast = useRef<ChargeForecast>({ shape: undefined, reached: 0 });
  return (
    <Drive
      key={String(shared)}
      {...props}
      useRules={shared ? useGuide : useOldGuide}
      forecast={forecast}
      handover={handover}
      askedAbout={askedAbout}
      onBroken={(at) => {
        setHandover(at);
        setShared(false);
      }}
    />
  );
}

function Drive({
  onDriving3d,
  useRules,
  forecast,
  handover,
  askedAbout,
  onBroken,
}: NavigationProps &
  Pick<GuideInput, "handover" | "onBroken"> & {
    useRules: typeof useGuide;
    /** The stop asked about aloud, also by the rules before these. */
    askedAbout: RefObject<string | undefined>;
    forecast: RefObject<ChargeForecast>;
  }) {
  const { formatDistance } = useDistances();
  const map = useMap();
  const { routes, selectedRoute, waypoints, routeStatus, options, charging } = useAppState();
  const dispatch = useDispatch();
  const selected = routes[selectedRoute];
  const destination = waypoints.at(-1);
  const routeEnd = selected?.shape.at(-1);
  const gap = routeEnd && destination ? distanceM(routeEnd, destination.lngLat) : 0;
  const endsShort = gap >= MISSED_STOP_M;
  const route = useGuidance(selected, endsShort);
  const isTrack = route?.id === "track";
  const warning = routeWarning(route);
  const simulateParam = useMemo(
    () => new URLSearchParams(window.location.search).get("simulate"),
    [],
  );
  const simulate = simulateParam !== null;
  const [fix, setFix] = useState<Fix | undefined>(handover?.fix);
  const fixRef = useRef<Fix | undefined>(undefined);
  fixRef.current = fix;
  const [voiceMode, setVoiceMode] = useVoiceMode();
  const mode = voiceMode.id;
  const { voice } = useVoice();
  useEffect(() => {
    if (mode !== "full" && typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }, [mode]);
  const [cameraMode, setCameraMode] = useState<"follow" | "overview" | "free">("follow");
  const following = cameraMode === "follow";
  // From the overview until Re-centre: the driving style hides road names and numbers.
  const [plainMap, setPlainMap] = useState(false);
  const [northUp] = useStored("navigation-north-up", false);
  // Each trip starts tilted, or flat with north at the top.
  const [follow3d, setFollow3d] = useState(!northUp);
  const banner = useRef<HTMLDivElement>(null);
  const marker = useRef<maplibregl.Marker | null>(null);
  const [markerElement] = useState(() => {
    const el = document.createElement("div");
    el.className = "marker nav-position";
    return el;
  });
  const shape = route?.shape;
  const cum = useMemo(() => (shape ? cumulative(shape) : []), [shape]);
  const details = useRouteDetails(route);
  const motorised = route ? isMotorised(route.costing) : false;
  // With north at the top 3D only tilts the map: the driving view looks along the road.
  const immersive = motorised && follow3d && !northUp;
  useEffect(() => {
    onDriving3d(immersive && !plainMap);
    return () => onDriving3d(false);
  }, [immersive, plainMap, onDriving3d]);
  const incidents = useRouteIncidents(
    motorised ? selected : undefined,
    motorised ? INCIDENTS_REFRESH_MS : undefined,
  );

  useWakeLock();
  const onFix = (fix: Fix) => {
    setFix(fix);
    guideRef.current?.onFix?.(fix);
  };
  const gps = useGeolocation(!simulate, onFix);
  useSimulatedPosition(route, simulate, simulateParam === "offroute", onFix);

  // Looking around pauses the camera until "Re-centre". In north-up mode,
  // let the user get back to north even after rotating in place without a new fix.
  useEffect(() => {
    if (!map) return;
    const pause = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) setCameraMode("free");
    };
    map.on("dragstart", pause);
    if (northUp) {
      map.on("rotatestart", pause);
      map.on("pitchstart", pause);
    }
    return () => {
      map.off("dragstart", pause);
      map.off("rotatestart", pause);
      map.off("pitchstart", pause);
    };
  }, [map, northUp]);

  // The follow camera takes a zoom back with the next position. The overview stays as the user
  // left it, also after a reroute or a resize.
  useEffect(() => {
    if (!map || cameraMode !== "overview") return;
    const leave = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) setCameraMode("free");
    };
    map.on("zoomstart", leave);
    map.on("rotatestart", leave);
    map.on("pitchstart", leave);
    return () => {
      map.off("zoomstart", leave);
      map.off("rotatestart", leave);
      map.off("pitchstart", leave);
    };
  }, [map, cameraMode]);

  const visits = useMemo(
    () => waypoints.map((w) => w && (charging?.get(w) ?? w.visit)),
    [waypoints, charging],
  );
  const landmarkRef = useRef<string | undefined>(undefined);
  const guide = useRules({
    route,
    endsShortM: endsShort ? gap : undefined,
    fix,
    waypoints,
    visits,
    routes,
    selectedRoute,
    routeStatus,
    options,
    incidents: incidents.onRoute,
    gpsProblem: gps.problem,
    simulate,
    motorised,
    mode,
    voice,
    landmark: landmarkRef,
    landmarkAt: (maneuver) => findLandmark(map, route, maneuver),
    handover,
    onBroken,
  });
  const guideRef = useRef<Guide>(undefined);
  guideRef.current = guide;
  const { progress, stops, ahead, arrived, toTrip, faster, question } = guide;
  // the route driven before the faster one, for as long as the car can simply stay on it
  // (asked again at the tap: a stop may have been reached since this was drawn), but not while a
  // stop is in doubt: what is left of the old route may not lead there
  const findBack = () =>
    faster?.old && !question && selected && progress && progress.snap.distanceM <= OFF_ROUTE_M
      ? wayBack(faster.old, faster.savingS, {
          route: selected,
          alongM: progress.snap.alongM,
          remainingS: progress.remainingS,
          reached: guide.reached(),
          here: {
            id: "my-location",
            name: t("myLocation"),
            lngLat: progress.snap.point,
            isMyLocation: true,
          },
          speedMps: fix?.speedMps,
        })
      : undefined;
  const progressRef = useRef(progress);
  progressRef.current = progress;

  // Off the route keep the last spot on it, even when route metadata changes.
  const rideFrame = useRef<RideFrame | undefined>(undefined);
  const traveled = useRef<TraveledLine | undefined>(undefined);
  useEffect(() => {
    if (!map || !shape) return;
    const redraw = () => showTraveled(map, traveled.current);
    map.on("style.load", redraw);
    return () => {
      map.off("style.load", redraw);
      showTraveled(map, undefined, traveled.current);
      traveled.current = undefined;
      rideFrame.current = undefined;
    };
  }, [map, shape]);

  const tunnel =
    !simulate &&
    routeStatus === "ready" &&
    !arrived &&
    gps.problem !== "denied" &&
    details &&
    fix &&
    (fix.accuracyM ?? 0) < OFF_ROUTE_M &&
    progress &&
    progress.snap.distanceM < OFF_ROUTE_M
      ? tunnelRide(details.tunnels, progress.snap.alongM, fix.speedMps)
      : undefined;
  const exitM = tunnel?.exitM;
  const tunnelSpeed = tunnel?.speed;

  // A road name or new traffic estimate can change progress between fixes.
  // Keep the current movement running until the next fix or camera change.
  const currentProgress = useEffectEvent(() => progress);
  useEffect(() => {
    if (!map || !fix) return;
    const progress = currentProgress();
    const snapped = progress && progress.snap.distanceM < OFF_ROUTE_M;
    const position = snapped ? progress.snap.point : fix.lngLat;
    if (!marker.current) {
      marker.current = new gl.Marker({
        element: markerElement,
        rotationAlignment: "map",
        pitchAlignment: "viewport",
        subpixelPositioning: true,
      })
        .setLngLat(position)
        .addTo(map);
    }
    let camera =
      immersive && snapped && shape
        ? driveCamera(
            shape,
            cum,
            progress.snap,
            progress.distanceToNext,
            fix.speedMps ?? 13,
            progress.bearing,
            progress.sinceTurn,
          )
        : {
            bearing: northUp ? 0 : (progress?.bearing ?? map.getBearing()),
            pitch: immersive ? 62 : follow3d ? 50 : 0,
            zoom: (fix.speedMps ?? 0) > 22 ? 15.5 : 17,
          };
    const car = marker.current;
    let target: RideFrame = {
      at: position,
      heading: northUp ? (progress?.bearing ?? 0) : camera.bearing,
      snap: snapped ? progress.snap : undefined,
      takenMs: fix.takenMs,
    };
    const show = (frame: RideFrame, draw: boolean) => {
      rideFrame.current = frame;
      if (!draw || !shape || !frame.snap) return;
      const line = traveledLine(shape, frame.snap, traveled.current);
      showTraveled(map, line, traveled.current);
      traveled.current = line;
    };
    const follow = (resize: boolean) => {
      if (!following) {
        car.setLngLat(target.at).setRotation(target.heading);
        show(target, true);
        rideFrame.current = undefined;
        return;
      }
      // Narrow landscape: the bottom row leaves a gap for the marker in its centre.
      const landscape = matchMedia("(max-height: 480px) and (orientation: landscape)").matches;
      const compact = landscape && matchMedia("(max-width: 540px)").matches;
      const padding = compact
        ? { top: Math.max(0, window.innerHeight - 80), bottom: 0, left: 0, right: 0 }
        : northUp
          ? {
              // The road ahead can be in any direction. Centre between the controls.
              top: landscape ? 0 : Math.round(banner.current?.getBoundingClientRect().bottom ?? 0),
              bottom: landscape ? 0 : 80,
              left: 0,
              right: 0,
            }
          : {
              top: Math.round(window.innerHeight * (immersive ? 0.54 : 0.45)),
              bottom: 80,
              left: 0,
              right: 0,
            };
      return ride(
        map,
        car,
        shape ?? [],
        cum,
        resize ? undefined : rideFrame.current,
        target,
        { ...camera, padding },
        landscape || resize,
        show,
      );
    };
    // Estimate only the drawing. Never feed an inferred position back into
    // snapping, spoken instructions, rerouting or arrival.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finish: (() => void) | undefined;
    const advance = () => {
      if (!shape || !snapped || exitM === undefined || tunnelSpeed === undefined) return;
      const elapsed = Date.now() - fix.takenMs;
      const alongM = Math.min(exitM, progress.snap.alongM + (tunnelSpeed * elapsed) / 1000);
      const spot = pointAlong(shape, cum, alongM, target.snap?.index);
      const a = shape[spot.index] as LngLat;
      const heading = bearingDeg(a, shape[spot.index + 1] ?? a);
      target = {
        snap: { ...spot, alongM },
        at: spot.point,
        takenMs: fix.takenMs + elapsed,
        heading,
      };
      camera = { ...camera, bearing: northUp ? 0 : heading };
      finish?.();
      finish = follow(false);
      if (alongM < exitM) timer = setTimeout(advance, 1000);
    };
    const delay = fix.takenMs + 2000 - Date.now();
    if (exitM !== undefined && delay <= 0) advance();
    else {
      finish = follow(false);
      if (exitM !== undefined) timer = setTimeout(advance, delay);
    }
    // Rotation can move the controls even with no new GPS fix.
    const resize = () => {
      finish?.();
      finish = follow(true);
    };
    map.on("resize", resize);
    return () => {
      clearTimeout(timer);
      finish?.();
      map.off("resize", resize);
    };
  }, [
    map,
    fix,
    following,
    markerElement,
    northUp,
    follow3d,
    immersive,
    cum,
    shape,
    exitM,
    tunnelSpeed,
  ]);

  useEffect(
    () => () => {
      marker.current?.remove();
      marker.current = null;
      map?.easeTo({
        pitch: 0,
        bearing: 0,
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        duration: 500,
      });
      if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    },
    [map],
  );

  // a landmark at the next turn ("at Aral"), from the map's own POIs around it
  const landmark = useLandmark(map, route, progress?.nextIndex);
  landmarkRef.current = landmark;
  const lastManeuver = route?.maneuvers[route.maneuvers.length - 1];
  const arrivalSide =
    lastManeuver?.type === 5 ? "right" : lastManeuver?.type === 6 ? "left" : undefined;

  // Not only along the route: an off-route fix snaps to the end too (300 m past the
  // destination is "0 m to go" on the route). The fix must really be there, and be precise.
  const fromEndM = fix && routeEnd ? distanceM(fix.lngLat, routeEnd) : Number.POSITIVE_INFINITY;
  // Only a real drive can replace the parked car and its ticket.
  const canPark = !simulate && motorised && route?.costing !== "truck";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per arrival
  useEffect(() => {
    if (!arrived || !fix || !canPark) return;
    writeStored("parking", { lngLat: fix.lngLat, at: new Date().toISOString() });
  }, [arrived]);

  // once per stop: a new route takes the question away for a moment
  // biome-ignore lint/correctness/useExhaustiveDependencies: said when it is asked
  useEffect(() => {
    const stop = question?.lngLat.join();
    if (!question || stop === askedAbout.current) return;
    askedAbout.current = stop;
    speak(tSpeech("stopVisited", { name: question.name }), { mode, voice }, { interrupt: false });
  }, [question?.lngLat.join()]);

  const next = progress?.next;
  const zoneAt = useZoneAt();
  // A charger can count as reached before the last turn. Keep the break in the
  // forecast until the car leaves, without putting the stop back in a reroute.
  const behind = guide.reached();
  const previous = forecast.current;
  let charge = previous.charge;
  const update = fix && progress && routeStatus === "ready" && (fix.accuracyM ?? 0) < OFF_ROUTE_M;
  if (update) {
    if (behind > (previous.shape === shape ? previous.reached : 0)) {
      const stop = waypoints[behind];
      const minutes = stop && charging?.get(stop)?.stayMin;
      charge = stop && minutes ? { at: stop.lngLat, ms: minutes * 60_000 } : undefined;
    }
    if (charge) {
      const end = stops[behind - 1];
      const toStop = end === undefined ? Infinity : end - progress.snap.alongM;
      const approaching =
        progress.snap.distanceM <= OFF_ROUTE_M &&
        toStop >= -STOP_REACHED_M &&
        toStop <= STOP_APPROACH_M;
      if (!approaching && distanceM(fix.lngLat, charge.at) > STOP_NEAR_M) charge = undefined;
      else if (charge.until === undefined && (fix.speedMps ?? 0) < STANDING_MPS)
        charge = { ...charge, until: fix.takenMs + charge.ms };
    }
  }

  useEffect(() => {
    if (update) forecast.current = { shape, reached: behind, charge };
  }, [forecast, update, shape, behind, charge]);

  // Some browsers send no fixes while parked.
  const [, refreshClock] = useState(0);
  const now = Date.now();
  const active = arrived ? undefined : charge;
  const hereMs = active?.until === undefined ? (active?.ms ?? 0) : Math.max(0, active.until - now);
  const counting = active?.until !== undefined && hereMs > 0;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => refreshClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [counting]);
  // The trip continues after this charge. A later stop may have a fixed departure.
  const estimating = !arrived && progress !== undefined;
  const times = estimating
    ? timesAhead(
        progress.remainingS,
        route?.legTimesS ?? [],
        visits,
        behind + guide.held,
        now + hereMs,
      )
    : [];
  const etaMs = times.at(-1)?.arrive ?? 0;
  // As on Android, the duration includes automatic charges. Manual stays affect only the clock.
  // While rerouting the waypoints may already be shorter than the route we still show.
  const chargingMin =
    estimating && charging
      ? waypoints
          .slice(1 - times.length, -1)
          .reduce((sum, w) => sum + ((w && charging.get(w)?.stayMin) ?? 0), 0)
      : 0;
  const etaZone = estimating && destination?.lngLat ? zoneAt(destination.lngLat) : undefined;
  const etaTime = estimating ? formatTime(etaMs, etaZone) : "";
  const eta =
    etaZone && isElsewhere(etaMs, etaZone) ? (
      <>
        {etaTime} <small>{t("localTimeLabel")}</small>
      </>
    ) : (
      etaTime
    );
  // Fit on entry or a new route. Position updates still move the marker and update
  // guidance, without taking the overview away or zooming on every fix.
  useEffect(() => {
    if (!map || !shape || cameraMode !== "overview" || arrived) return;
    const fit = (duration: number) => {
      const snap = progressRef.current?.snap;
      const onRoute = snap && snap.distanceM < OFF_ROUTE_M;
      const ahead = onRoute ? shape.slice(snap.index + 1) : shape.slice();
      const position = onRoute ? snap.point : fixRef.current?.lngLat;
      if (position) ahead.push(position);
      if (destination) ahead.push(destination.lngLat);
      map.fitBounds(bboxOf(ahead), {
        absolutePadding: true,
        padding: overviewPadding(),
        bearing: 0,
        pitch: 0,
        maxZoom: 16,
        duration,
      });
    };
    fit(700);
    const resize = () => fit(0);
    map.on("resize", resize);
    return () => {
      map.off("resize", resize);
    };
  }, [map, shape, cameraMode, destination, arrived]);
  const sign =
    details && progress && !gps.problem && progress.snap.distanceM <= OFF_ROUTE_M
      ? speedLimitAt(details.speedLimits, progress.snap.alongM)
      : undefined;
  const lanes =
    details && progress && progress.distanceToNext < 2000
      ? details.lanes.get(progress.nextIndex)
      : undefined;

  // a turn with its distance (and its lanes, and the one after it) only while positions come.
  // (While a new route is on its way the old one's turn stays, unlike in the Android app:
  // back on the route it is the one to follow, and nothing here calls the reroute off.)
  const live = !gps.problem;
  const offTrack = isTrack && progress && progress.snap.distanceM > OFF_ROUTE_M;
  const showTurn = live && !arrived && !offTrack;
  const scene =
    immersive &&
    following &&
    showTurn &&
    routeStatus === "ready" &&
    progress &&
    progress.snap.distanceM < OFF_ROUTE_M;
  const turn =
    scene && progress.distanceToNext < 300 && next && !isArrival(next.type) ? next : undefined;
  const junction = turn && shape?.[turn.beginShapeIndex];
  const turning = scene ? progress.turning : undefined;
  const arrow = turning ?? turn;
  const laneOffset = useStreetScene(
    map,
    shape,
    cum,
    details,
    scene ? progress.snap.alongM : undefined,
    arrow && cum[arrow.beginShapeIndex],
    turning && progress ? details?.lanes.get(progress.nextIndex - 1) : lanes,
    next?.driveOnLeft,
  );
  useTurnArrow(
    map,
    shape,
    cum,
    arrow,
    (turning ? next : progress?.after)?.beginShapeIndex,
    laneOffset,
  );

  const overlay = (
    <section className="navigation" aria-label={t("start")} ref={observeTripBar}>
      {route &&
        createPortal(
          positionIcon(route.costing, options.wheelchair, immersive && following),
          markerElement,
        )}
      {map && turn && junction && (turn.streetNames[0] || turn.sign?.toward[0] || lanes) ? (
        <JunctionSign map={map} at={junction} turn={turn} lanes={lanes} />
      ) : null}
      <div className="nav-banner" aria-live="polite" ref={banner}>
        {gps.problem ? (
          <div className="nav-gps" role="alert">
            {t(
              gps.problem === "denied"
                ? "gpsDenied"
                : gps.problem === "unavailable"
                  ? "gpsUnavailable"
                  : "gpsWaiting",
            )}{" "}
            {gps.problem !== "waiting" ? (
              <button type="button" className="link-button" onClick={gps.retry}>
                {t("tryAgain")}
              </button>
            ) : null}
          </div>
        ) : null}
        {routeStatus !== "ready" ? (
          <div className="nav-status" role="status">
            {routeStatus !== "loading"
              ? t("rerouteFailed")
              : toTrip
                ? t("routeFromHere")
                : t("rerouting")}
          </div>
        ) : null}
        {question ? (
          <fieldset className="nav-question">
            <legend>{t("stopVisited", { name: question.name })}</legend>
            <button type="button" className="action" onClick={() => guide.answerStop(true)}>
              {t("signYes")}
            </button>
            <button type="button" className="action" onClick={() => guide.answerStop(false)}>
              {t("signNo")}
            </button>
          </fieldset>
        ) : null}
        {!route ? (
          routeStatus === "ready" ? (
            <div className="nav-instruction">{t(toTrip ? "routeFromHere" : "rerouting")}</div>
          ) : null
        ) : arrived ? (
          <div className="nav-instruction">
            <Icon name="arrive" size={36} />
            <div>
              <div className="nav-main">
                {endsShort ? t("routeEndsShort", { distance: formatDistance(gap) }) : t("arrived")}
              </div>
              {destination ? (
                <div className="nav-sub">
                  {[
                    destination.name,
                    arrivalSide === "right"
                      ? t("destinationRight")
                      : arrivalSide === "left"
                        ? t("destinationLeft")
                        : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              ) : null}
              {destination && !endsShort ? (
                <ArrivalRating key={destination.id} place={destination} />
              ) : null}
            </div>
          </div>
        ) : next &&
          gps.problem === "waiting" &&
          progress &&
          progress.snap.distanceM <= OFF_ROUTE_M ? (
          // no position for a while (a tunnel): where the car is on the way to that turn is
          // not known, so it is told as the turn of the last position, without a distance
          <div className="nav-instruction">
            <div className="nav-main">
              <bdi lang={speechLanguage}>
                {tSpeech("lastKnownTurn", {
                  turn: withOneLanguage(next.instruction, next.streetNames, speechLanguage),
                })}
              </bdi>
            </div>
          </div>
        ) : !live ? null : offTrack ? (
          (fix?.accuracyM ?? 0) < OFF_ROUTE_M ? (
            <div className="nav-instruction">{t("rejoinTrack")}</div>
          ) : null
        ) : next ? (
          <div className="nav-instruction">
            <Icon name={maneuverIcon(next)} size={40} />
            <div>
              {routeStatus === "ready" && progress && progress.snap.distanceM <= OFF_ROUTE_M ? (
                <NavigationSteps
                  key={route.id}
                  maneuvers={route.maneuvers}
                  nextIndex={progress.nextIndex}
                  distanceToNext={progress.distanceToNext}
                  eta={eta}
                />
              ) : null}
              <div className="nav-distance">{formatDistance(progress?.distanceToNext ?? 0)}</div>
              {/* Valhalla's language, English in an Arabic UI: its own direction */}
              <div className="nav-main">
                <bdi lang={speechLanguage}>
                  {withOneLanguage(next.instruction, next.streetNames, speechLanguage)}
                </bdi>
              </div>
              {landmark ? (
                <div className="nav-sub">{t("landmarkAt", { name: landmark })}</div>
              ) : null}
              {next.sign ? <SignLine sign={next.sign} /> : null}
            </div>
          </div>
        ) : (
          // (without a position there's nothing being worked out: the notice above says why)
          <div className="nav-instruction">{t("routing")}</div>
        )}
        {lanes && showTurn ? (
          // lanes in their order on the road, left to right, in every language
          <Lanes lanes={lanes} />
        ) : null}
        {/* as on Android, for as long as it is the way: there may be no report of the closure */}
        {warning && !arrived ? (
          <div className="nav-traffic" role="status">
            <Icon name="warning" size={18} />
            <span>{t(warning)}</span>
          </div>
        ) : null}
        {/* A reroute can pick a path beside steps after the user left the planner. */}
        {routeStatus === "ready"
          ? selected?.wheelchairEnds?.map((i) =>
              i === 0 && (arrived || (progress?.nextIndex ?? 0) > 1) ? null : (
                <div key={i} className="nav-status" role="status">
                  {t("wheelchairNearbyPath", { name: waypoints[i]?.name ?? t("myLocation") })}
                </div>
              ),
            )
          : null}
        {faster && !arrived && (!faster.old || faster.old.instead === shape) ? (
          <div className="nav-status nav-faster" role="status">
            <Icon name="directions" size={18} />{" "}
            {Number.isFinite(faster.savingS)
              ? t("fasterRoute", { min: Math.round(faster.savingS / 60) })
              : t("closedAhead")}
            {live && routeStatus === "ready" && findBack() ? (
              <button
                type="button"
                className="nav-back"
                onClick={() => {
                  const back = findBack();
                  if (!back) return;
                  guide.take(back.waypoints, back.route, back.among);
                  // (also cuts "taking a faster route" short)
                  speak(tSpeech("backToOldRoute"), { mode, voice }, { alert: true });
                }}
              >
                {t("backToOldRoute")}
              </button>
            ) : null}
          </div>
        ) : null}
        {ahead && !arrived && !offTrack ? (
          <div className="nav-traffic" role="status">
            <Icon name="traffic" size={18} />
            {/* the title in its own direction: a German title in Arabic is cut at its end */}
            <span className="nav-traffic-title" dir="auto">
              {eventTitle(ahead.event)}
            </span>
            {ahead.event.delayMinutes ? (
              <span className="nav-traffic-delay">
                · {t("delay", { min: ahead.event.delayMinutes })}
              </span>
            ) : null}
            <strong>{formatDistance(ahead.aheadM)}</strong>
          </div>
        ) : null}
        {progress?.after &&
        showTurn &&
        !isArrival(next?.type ?? 0) &&
        progress.distanceToNext < 600 ? (
          <div className="nav-then">
            {t("thenLabel")} <Icon name={maneuverIcon(progress.after)} size={18} />
          </div>
        ) : null}
        {!voice && mode !== "muted" ? (
          <div className="nav-no-voice">{t("noLocalVoice")}</div>
        ) : null}
      </div>

      {!arrived && live ? (
        <SpeedDisplay
          limit={sign?.limit}
          speedMps={fix?.speedMps}
          mph={sign?.mph ?? (!!progress && mphAt(route?.mph, progress.snap.index))}
        />
      ) : null}

      <div className="nav-footer">
        {arrived ? null : progress ? (
          <div className="nav-eta">
            <strong>{eta}</strong>
            <span>
              {formatDuration(progress.remainingS + chargingMin * 60 + hereMs / 1000)} ·{" "}
              {formatDistance(progress.remainingM)}
            </span>
          </div>
        ) : (
          <div className="nav-eta">{simulate ? t("simulation") : t("locate")}</div>
        )}
        {motorised &&
        route &&
        !arrived &&
        live &&
        routeStatus === "ready" &&
        progress &&
        progress.snap.distanceM <= OFF_ROUTE_M &&
        (fix?.accuracyM ?? 0) < OFF_ROUTE_M &&
        fix?.speedMps !== undefined &&
        fix.speedMps >= 0 &&
        fix.speedMps <= 0.5 ? (
          <DriveSearch
            key={route.id}
            shape={route.shape}
            stops={stops}
            progress={progress}
            getReached={guide.reached}
            onAdd={guide.take}
          />
        ) : null}
        {!following ? (
          <button
            type="button"
            className="action nav-recenter"
            onClick={() => {
              setCameraMode("follow");
              setPlainMap(false);
            }}
          >
            <Icon name="locate" size={16} />
            <span>{t("recenter")}</span>
          </button>
        ) : !arrived ? (
          <button
            type="button"
            className="icon-button"
            aria-label={t("routeOverview")}
            title={t("routeOverview")}
            onClick={() => {
              setCameraMode("overview");
              setPlainMap(true);
            }}
          >
            <Icon name="directions" />
          </button>
        ) : null}
        <span className="icon-button nav-voice">
          <Icon name={voiceMode.icon} />
          <select
            aria-label={t("voiceGuidance")}
            title={t(voiceMode.label)}
            value={mode}
            onChange={(event) => setVoiceMode(event.target.value)}
          >
            {voiceModes.map(({ id, label }) => (
              <option key={id} value={id}>
                {t(label)}
              </option>
            ))}
          </select>
        </span>
        <button
          type="button"
          className="action danger"
          onClick={() => {
            // ended near the destination by car: that's where it's parked
            if (
              canPark &&
              fix &&
              progress &&
              progress.remainingM < PARK_ON_END_M &&
              fromEndM < PARK_ON_END_M
            )
              writeStored("parking", { lngLat: fix.lngLat, at: new Date().toISOString() });
            dispatch({ type: "stopNavigation" });
          }}
        >
          {t("stopNavigation")}
        </button>
      </div>
    </section>
  );
  return (
    <>
      <MapControls
        navigation={{
          following: following && !!fix,
          follow3d,
          setFollow3d: (on) => {
            setFollow3d(on);
            // tilted by the button, the overview is the user's own view too
            setCameraMode((mode) => (mode === "overview" ? "free" : mode));
          },
        }}
      />
      {overlay}
    </>
  );
}
