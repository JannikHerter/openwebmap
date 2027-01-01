import type * as maplibregl from "maplibre-gl";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { routeChoices } from "../directions/alternatives.ts";
import { maneuverIcon } from "../directions/maneuvers.ts";
import { showTraveled } from "../directions/RouteLayer.tsx";
import {
  fetchRouteDetails,
  type Lane,
  laneIcon,
  type RouteDetails,
  speedLimitAt,
  stopShapeIndices,
} from "../directions/routeDetails.ts";
import { fetchLiveTimeS } from "../directions/routeTraffic.ts";
import { MISSED_STOP_M } from "../directions/trace.ts";
import {
  fetchLiveRoute,
  isArrival,
  isMotorised,
  type Maneuver,
  type ManeuverSign,
  mphAt,
  type Route,
} from "../directions/valhalla.ts";
import { timesAhead, waits } from "../directions/visits.ts";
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
import type { Place } from "../search/photon.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { eventTitle } from "../traffic/labels.ts";
import { useRouteIncidents } from "../traffic/useRouteIncidents.ts";
import { Icon } from "../ui/Icon.tsx";
import { MapControls } from "../ui/MapControls.tsx";
import { DriveSearch } from "./DriveSearch.tsx";
import "./drive3d.css";
import "./notices.css";
import "./steps.css";
import "./tripBar.css";
import { driveCamera, turnExtent, useTurnArrow } from "./drive3d.ts";
import { gpsLost, usablePosition } from "./gps.ts";
import { positionIcons } from "./positionIcons.ts";
import {
  firstSnap,
  remainingTime,
  snapAhead,
  stopPositions,
  stopsReached,
  type TraveledLine,
  traveledLine,
  tripFrom,
} from "./progress.ts";
import { type RideFrame, ride, tunnelRide } from "./ride.ts";
import { countStops, type Signal, type StopCount, signalAt, visitable } from "./stopsInDoubt.ts";
import { useStreetScene } from "./streetScene.ts";
import {
  avoidsClosures,
  canStillFollow,
  closuresAhead,
  eventsAhead,
  isClosedRoad,
  positionEvents,
  recordsOf,
  reportToSay,
  routeWarning,
  shownAhead,
  worthSwitching,
} from "./traffic.ts";
import { speak, useVoice, useVoiceMode, voiceModes } from "./voice.ts";
import {
  LANDMARK_FILTER,
  spokenInstruction,
  withDistance,
  withLandmark,
  withOneLanguage,
} from "./wording.ts";

const OFF_ROUTE_M = 50;
/** Moved this far, the direction from where the car was says where it is going (not GPS jitter). */
const MOVED_M = 10;
/** … and up to this far: beyond it, from before a gap in the positions (a tunnel), it says little. */
const JUMP_M = 100;
const OFF_ROUTE_FIXES = 3;
const ARRIVAL_M = 25;
/** How far from the end of the route a fix may be to count as arrived. */
const ARRIVAL_RADIUS_M = 50;
/** Fixes vaguer than this never announce arrival (or save the parking spot). */
const ARRIVAL_MAX_ACCURACY_M = 100;
const RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** "End" this close to the destination still remembers where the car is parked. */
const PARK_ON_END_M = 300;
/** Traffic reports on the route are looked up again this often while driving. */
const INCIDENTS_REFRESH_MS = 120_000;
/** How often a faster way is looked for (sooner in the simulation, to try it out). */
const FASTER_CHECK_MS = 180_000;
const FASTER_CHECK_SIMULATED_MS = 20_000;
/** Close to the destination another way isn't worth looking for. */
const FASTER_MIN_REMAINING_M = 5_000;
/** How long "Faster route found" stays on the screen. */
const FASTER_NOTICE_MS = 15_000;
/** After "taking a faster route", the next turn waits its turn to be said instead of cutting in. */
const NOTICE_SPEECH_MS = 8_000;
/** After a way round a closure was turned down for its turn-off being too close: ask again soon. */
const CLOSURE_RECHECK_MS = 30_000;

interface Fix {
  takenMs: number;
  lngLat: LngLat;
  speedMps?: number;
  accuracyM?: number;
}

/** Only these fields guide the drive. A later comparison route and road labels mustn't
 * restart the camera, reset arrival or announce the same turn again. */
type Guidance = Pick<
  Route,
  | "id"
  | "shape"
  | "maneuvers"
  | "timeS"
  | "legTimesS"
  | "lengthM"
  | "costing"
  | "mph"
  | "departAt"
  | "timeRestricted"
  | "passesClosure"
  | "trafficIncomplete"
>;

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

/** Something is being said right now (or the browser can't tell). */
const speaking = () => typeof speechSynthesis !== "undefined" && speechSynthesis.speaking;

/** Within this of a turn, a named POI of a landmark kind is worth mentioning. */
const LANDMARK_M = 40;

function useLandmark(
  map: maplibregl.Map | null,
  route: Guidance | undefined,
  nextIndex: number | undefined,
): string | undefined {
  const [name, setName] = useState<string>();
  useEffect(() => {
    setName(undefined);
    if (!map || !route || nextIndex === undefined) return;
    const m = route.maneuvers[nextIndex];
    const at = m ? route.shape[m.beginShapeIndex] : undefined;
    // not for the start, and not again at a roundabout's exit (right by its entrance)
    if (!m || !at || isArrival(m.type) || [1, 2, 3, 27].includes(m.type)) return;
    const find = () => {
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
      setName(best?.name);
    };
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

/** Why there is no position: access refused, no signal, or none for a while. */
export type GpsProblem = "denied" | "unavailable" | "waiting";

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
  const side = matchMedia(
    "(max-height: 480px) and (orientation: landscape) and (min-width: 541px)",
  ).matches;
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

export function Navigation({ onDriving3d }: { onDriving3d: (on: boolean) => void }) {
  const { formatDistance, formatSpokenDistance, units } = useDistances();
  const map = useMap();
  const { routes, selectedRoute, waypoints, routeStatus, options, charging } = useAppState();
  const dispatch = useDispatch();
  const selected = routes[selectedRoute];
  const destination = waypoints.at(-1);
  const routeEnd = selected?.shape.at(-1);
  const gap = routeEnd && destination ? distanceM(routeEnd, destination.lngLat) : 0;
  const endsShort = gap >= MISSED_STOP_M;
  const route = useGuidance(selected, endsShort);
  const warning = routeWarning(route);
  const simulateParam = useMemo(
    () => new URLSearchParams(window.location.search).get("simulate"),
    [],
  );
  const simulate = simulateParam !== null;
  const [fix, setFix] = useState<Fix | undefined>();
  const fixRef = useRef<Fix | undefined>(undefined);
  fixRef.current = fix;
  const [voiceMode, setVoiceMode] = useVoiceMode();
  const mode = voiceMode.id;
  const { voice } = useVoice();
  // Read when speaking, including after a route lookup. A late voice or a change of
  // mode must not repeat a turn or the arrival.
  const speech = useRef({ mode, voice });
  speech.current = { mode, voice };
  useEffect(() => {
    if (mode !== "full" && typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }, [mode]);
  const offRouteCount = useRef(0);
  /** The last spot along the route (of that route: keyed by its shape, from its first render on). */
  const lastAlong = useRef<{ shape?: unknown; m?: number; fix?: Fix; before?: number }>({});
  /** Where the car was when it had last moved `MOVED_M`, and in which direction it moved then. */
  const moved = useRef<{ from?: LngLat; deg?: number }>({});
  const [cameraMode, setCameraMode] = useState<"follow" | "overview" | "free">("follow");
  const following = cameraMode === "follow";
  // From the overview until Re-centre: the driving style hides road names and numbers.
  const [plainMap, setPlainMap] = useState(false);
  const [northUp] = useStored("navigation-north-up", false);
  // Each trip starts tilted, or flat with north at the top.
  const [follow3d, setFollow3d] = useState(!northUp);
  const banner = useRef<HTMLDivElement>(null);
  const spoken = useRef(new Set<string>());
  const marker = useRef<maplibregl.Marker | null>(null);
  const [markerElement] = useState(() => {
    const el = document.createElement("div");
    el.className = "marker nav-position";
    return el;
  });
  const shape = route?.shape;
  const cum = useMemo(() => (shape ? cumulative(shape) : []), [shape]);
  const total = cum[cum.length - 1] ?? 0;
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
  /** Traffic reports announced already (kept across reroutes: the same jam once). */
  const announced = useRef(new Set<string>());
  /** Until then a turn prompt is queued behind what is being said (see NOTICE_SPEECH_MS). */
  const queueTurnsUntil = useRef(0);
  /** Where the last new route was asked from, until the car is on a route again. */
  const reroutedFrom = useRef<LngLat | undefined>(undefined);
  /** How far along the current route the car has been. */
  // how many of the trip's stops are reached on this route (`stopsReached`): what "stop
  // reached" is said for and what a reroute leaves out
  // (of this route's line: a new route is a new count, the same one with more details is not)
  // (`held`: behind on the route, but the driver is asked whether the car was there)
  const reached = useRef<StopCount & { shape: unknown; fix?: Fix }>({
    shape: undefined,
    n: 0,
    held: 0,
  });
  // the next stops on the route that the car may have been at without a position
  const [maybeVisited, setMaybeVisited] = useState<Place[]>([]);
  const signal = useRef<Signal | undefined>(undefined);
  const [, showAnswer] = useState(0);
  // the route is one asked from where the car was (a reroute), not the planned trip's
  const rerouted = useRef(false);
  /** The car has been on the planned route since navigation started. */
  const beenOnRoute = useRef(false);
  // the route being asked for is the first one from where the car is, for a trip planned from
  // elsewhere: not a detour ("Recalculating"), the way to the trip ("Route from your location")
  const [toTrip, setToTrip] = useState(false);
  const [faster, setFaster] = useState<{ savingS: number; until: number }>();
  // the route on which the destination was reached: from then on it stays reached (as on
  // Android), with no more route work, so the walk to the door doesn't bring the turns back
  // (nor take away the question how it was)
  const [arrivedOn, setArrivedOn] = useState<Guidance>();

  useWakeLock();
  const gps = useGeolocation(!simulate, setFix);
  useSimulatedPosition(route, simulate, simulateParam === "offroute", setFix);

  // reset per route
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the route changes
  useEffect(() => {
    spoken.current.clear();
    offRouteCount.current = 0;
    // (the last spot along the route and the moves are keyed by its shape, see `progress`)
  }, [route]);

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

  // The stops of the route that is driven: a trip asked for anew has fewer, but until its route
  // is there, the old one goes on with its own (as on Android).
  const planned = useRef(waypoints);
  if (routeStatus === "ready") planned.current = waypoints;
  const plannedTrip = planned.current;
  const stops = useMemo(
    () => (route && plannedTrip.length > 2 ? stopPositions(route, plannedTrip) : []),
    [route, plannedTrip],
  );
  const progress = useMemo(() => {
    if (!route || !fix) return undefined;
    // the direction the car moves, from where it was (not GPS jitter)
    // (a jump, after a gap in the positions, says little of it; nor a move within the
    // position's error: drift while standing)
    // a new route: nothing of the one before (its first render already counts stops)
    if (lastAlong.current.shape !== route.shape) {
      // One asked from where the car is begins there: not at the nearest spot, which may be on
      // the way back beyond a stop when the car drove on away from it meanwhile.
      lastAlong.current = { shape: route.shape, m: rerouted.current ? 0 : undefined };
      moved.current = {};
    }
    // A fix as vague as the route is wide moves neither the last spot along it nor where the
    // car came from: snapped onto the way back, it would have the next precise one matched
    // there too (beyond a stop the car is still short of)
    const precise = (fix.accuracyM ?? 0) < OFF_ROUTE_M;
    const from = moved.current.from;
    const movedM = from ? distanceM(from, fix.lngLat) : undefined;
    if (precise && (!from || (movedM ?? 0) >= Math.max(MOVED_M, 2 * (fix.accuracyM ?? 0)))) {
      const step = from && (movedM ?? 0) <= JUMP_M;
      moved.current = { from: fix.lngLat, deg: step ? bearingDeg(from, fix.lngLat) : undefined };
    }
    const last = lastAlong.current.m;
    if (lastAlong.current.fix !== fix) {
      lastAlong.current.fix = fix;
      lastAlong.current.before = last;
    }
    const deg = moved.current.deg;
    const done = reached.current.shape === route.shape ? reached.current.n : 0;
    const first =
      last === undefined
        ? firstSnap(route.shape, fix.lngLat, OFF_ROUTE_M, fix.accuracyM, deg)
        : undefined;
    // (the direction decides only near a stop, where the route may turn back, and after a gap)
    const ahead =
      last === undefined
        ? undefined
        : snapAhead(
            route.shape,
            fix.lngLat,
            last,
            OFF_ROUTE_M,
            deg,
            stops,
            cum,
            done,
            fix.accuracyM,
          );
    const snap = first?.snap ?? ahead;
    const unsure = first?.unsure ?? ahead?.unsure;
    if (!snap) return undefined;
    if (snap.distanceM <= OFF_ROUTE_M && precise && !unsure) lastAlong.current.m = snap.alongM;
    const nextIndex = route.maneuvers.findIndex((m) => m.beginShapeIndex > snap.index);
    const next =
      nextIndex >= 0 ? route.maneuvers[nextIndex] : route.maneuvers[route.maneuvers.length - 1];
    const after = nextIndex >= 0 ? route.maneuvers[nextIndex + 1] : undefined;
    const previous = route.maneuvers[nextIndex - 1];
    const distanceToNext = next
      ? Math.max(0, (cum[next.beginShapeIndex] ?? total) - snap.alongM)
      : 0;
    const remainingM = Math.max(0, total - snap.alongM);
    const remainingS = remainingTime(route, nextIndex, distanceToNext, remainingM, total);
    const a = route.shape[snap.index] as LngLat;
    // At a U-turn the shape can start with two identical points.
    const b =
      cum[snap.index + 1] === cum[snap.index]
        ? pointAlong(route.shape, cum, snap.alongM + 2, snap.index).point
        : (route.shape[snap.index + 1] ?? a);
    const lastTurn = previous && nextIndex > 1 && !isArrival(previous.type) ? previous : undefined;
    const tip = lastTurn && turnExtent(route.shape, cum, lastTurn, next?.beginShapeIndex)?.tip;
    return {
      snap,
      /** Along the route: the last spot before this position. */
      lastAlongM: lastAlong.current.before,
      next,
      nextIndex,
      after,
      distanceToNext,
      sinceTurn: tip === undefined ? Infinity : snap.alongM - tip,
      turning: tip !== undefined && snap.alongM < tip ? lastTurn : undefined,
      remainingM,
      remainingS,
      bearing: bearingDeg(a, b),
    };
  }, [route, fix, cum, total, stops]);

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
    !arrivedOn &&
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
  const landmarkRef = useRef(landmark);
  landmarkRef.current = landmark;
  const lastManeuver = route?.maneuvers[route.maneuvers.length - 1];
  const arrivalSide =
    lastManeuver?.type === 5 ? "right" : lastManeuver?.type === 6 ? "left" : undefined;

  // voice prompts
  useEffect(() => {
    // Keep the first prompt available while the browser is still loading voices.
    if (!progress?.next || !route || !voice) return;
    // Only on the route, and not while a new one is asked for (a detour may cross the old
    // route): there the progress is the nearest spot on a road the car is not on, and its
    // next turn is not one to say on this one (the same for stops and traffic).
    if (progress.snap.distanceM > OFF_ROUTE_M || routeStatus !== "ready") return;
    // nor from a fix as vague as the route is wide: it may lie on the way back, or 100 m
    // ahead (a turn said early is not said again when the car gets there)
    if ((fix?.accuracyM ?? 0) >= OFF_ROUTE_M) return;
    const { next, nextIndex, distanceToNext } = progress;
    const speed = fix?.speedMps ?? 13;
    // right after "taking a faster route" the turn is said after it, not instead of it
    const interrupt = Date.now() >= queueTurnsUntil.current;
    const key = `${route.id}:${nextIndex}`;
    if (distanceToNext < Math.max(60, speed * 7) && !spoken.current.has(`${key}:pre`)) {
      spoken.current.add(`${key}:pre`);
      spoken.current.add(`${key}:alert`);
      const text = withOneLanguage(
        next.verbalPre ?? next.instruction,
        next.streetNames,
        speechLanguage,
      );
      speak(withLandmark(spokenInstruction(text, units), landmarkRef.current), speech.current, {
        interrupt,
      });
    } else if (
      distanceToNext < Math.max(400, speed * 25) &&
      distanceToNext > 150 &&
      !spoken.current.has(`${key}:alert`)
    ) {
      spoken.current.add(`${key}:alert`);
      const alert =
        next.verbalAlert && withOneLanguage(next.verbalAlert, next.streetNames, speechLanguage);
      // the early prompt says how far: the same words as at the turn could make drivers turn
      // into an earlier street
      speak(alert && withDistance(alert, distanceToNext, units), speech.current, { interrupt });
    }
  }, [progress, route, fix, routeStatus, voice, units]);

  // As on Android, warn when the only route back takes a restricted or closed road.
  useEffect(() => {
    if (!rerouted.current || !route || (!route.timeRestricted && !route.passesClosure)) return;
    speak(
      tSpeech(route.timeRestricted ? "routeTimeRestricted" : "routePassesClosure"),
      speech.current,
      {
        alert: true,
        interrupt: false,
      },
    );
  }, [route]);

  // The clock and "Stop reached" must use the same fix, even if the car stays there.
  const previous = reached.current.shape === route?.shape ? reached.current : undefined;
  const precise = (fix?.accuracyM ?? 0) < OFF_ROUTE_M;
  const counted: StopCount = { n: previous?.n ?? 0, held: previous?.held ?? 0 };
  let count = counted;
  if (
    progress &&
    fix &&
    route &&
    routeStatus === "ready" &&
    arrivedOn !== route &&
    previous?.fix !== fix
  ) {
    const found = (alongM?: number) =>
      stopsReached(
        stops,
        waypoints,
        counted.n,
        alongM,
        // A vague fix can put the car beyond a stop it is still short of.
        precise ? fix.lngLat : undefined,
        rerouted.current,
      );
    count = countStops(
      counted,
      found(precise && progress.snap.distanceM <= OFF_ROUTE_M ? progress.snap.alongM : undefined),
      found(),
      { shape: route.shape, cum, stops },
      progress.lastAlongM,
      progress.snap,
    );
  }
  const { n: behind, held } = count;
  // The stop to ask about: one this route has behind it, or the next one ahead. (While a new
  // route is asked for, the trip is that one's already.)
  const ready = routeStatus === "ready";
  const nextStop = waypoints.slice(1, -1)[ready ? behind : 0];
  const maybe = maybeVisited[0];
  const asked =
    (ready && held) || (nextStop && maybe && distanceM(nextStop.lngLat, maybe.lngLat) < 1)
      ? nextStop
      : undefined;
  useEffect(() => {
    if (fix && (fix.accuracyM ?? 0) < OFF_ROUTE_M)
      signal.current = signalAt(signal.current, fix.lngLat, Date.now());
  }, [fix]);

  // off-route detection → reroute from the current position
  useEffect(() => {
    if (!progress || !fix || routeStatus !== "ready" || (route && arrivedOn === route)) return;
    let before: number | undefined;
    if (route) {
      if (reached.current.shape !== route.shape)
        reached.current = { shape: route.shape, n: 0, held: 0 };
      // An address arriving for a pin can change the waypoints between GPS fixes.
      if (reached.current.fix === fix) return;
      reached.current.fix = fix;
      before = reached.current.n;
      reached.current.n = behind;
      reached.current.held = held;
      if (behind > before || held) setMaybeVisited([]);
      // "Stop reached" for each stop reached with this position
      for (let i = before + 1; i <= reached.current.n; i++) {
        const key = `${route.id}:${route.shape.length}:stop:${i}`;
        if (spoken.current.has(key)) continue;
        spoken.current.add(key);
        // queued behind a turn prompt of this same position, not cutting it off
        speak(tSpeech("stopReached", { name: waypoints[i]?.name ?? "" }), speech.current, {
          interrupt: false,
        });
      }
    }
    if (progress.snap.distanceM > OFF_ROUTE_M && (fix.accuracyM ?? 0) < OFF_ROUTE_M) {
      // Asked from this spot already, and this route was the answer: it begins on the nearest
      // road, and the car stands beside that (a square, a field, a large car park). Asking
      // again would bring it again, every few seconds.
      const asked = reroutedFrom.current;
      if (asked && distanceM(asked, fix.lngLat) < OFF_ROUTE_M) {
        offRouteCount.current = 0;
        return;
      }
      offRouteCount.current++;
      if (offRouteCount.current >= OFF_ROUTE_FIXES) {
        offRouteCount.current = 0;
        reroutedFrom.current = fix.lngLat;
        const first = !rerouted.current && !beenOnRoute.current && !waypoints[0]?.isMyLocation;
        setToTrip(first);
        // after a "stop reached" of this same position, not cutting it off
        speak(tSpeech(first ? "routeFromHere" : "rerouting"), speech.current, {
          interrupt: before === reached.current.n,
        });
        const here: Place = {
          id: "my-location",
          name: t("myLocation"),
          lngLat: fix.lngLat,
          isMyLocation: true,
        };
        rerouted.current = true;
        // (the question stays when the new route has the stop ahead)
        const ahead = route ? waypoints.slice(1, -1).slice(behind) : [];
        const places = ahead.filter((w) => w !== null);
        const gap = signal.current?.gap;
        const doubted =
          held ||
          visitable(
            gap,
            places.map((w) => w.lngLat),
          );
        if (doubted) setMaybeVisited(places.slice(0, doubted));
        if (signal.current) signal.current.gap = undefined;
        dispatch({
          type: "reroute",
          // the stops reached stay behind (and only those)
          waypoints: route
            ? tripFrom(
                here,
                waypoints,
                reached.current.shape === route.shape ? reached.current.n : 0,
              )
            : [here, ...waypoints.slice(1)],
        });
      }
    } else {
      offRouteCount.current = 0;
      if (progress.snap.distanceM <= OFF_ROUTE_M) {
        reroutedFrom.current = undefined;
        if ((fix.accuracyM ?? 0) < OFF_ROUTE_M) beenOnRoute.current = true;
      }
    }
  }, [progress, fix, routeStatus, dispatch, route, waypoints, arrivedOn, behind, held]);

  /** The answer to "Were you at the bakery?". */
  const answerStop = (visited: boolean) => {
    if (!fix) return;
    const passed = ready && held > 0;
    if (visited && passed) {
      // the route goes on past it already
      reached.current.n++;
      reached.current.held--;
      showAnswer((i) => i + 1);
      return;
    }
    setMaybeVisited(visited ? maybeVisited.slice(1) : []);
    // the route goes there already
    if (!visited && !passed) return;
    rerouted.current = true;
    offRouteCount.current = 0;
    reroutedFrom.current = fix.lngLat;
    setToTrip(false);
    const here: Place = {
      id: "my-location",
      name: t("myLocation"),
      lngLat: fix.lngLat,
      isMyLocation: true,
    };
    dispatch({
      type: "reroute",
      waypoints: tripFrom(here, waypoints, (ready ? behind : 0) + (visited ? 1 : 0)),
    });
  };

  // the traffic reports ahead on the route: the nearest is shown, each announced once when it
  // comes close (also the one after a jam we are in)
  const reports = useMemo(
    () => (shape ? positionEvents(incidents.onRoute, shape) : []),
    [shape, incidents.onRoute],
  );
  const allAhead = useMemo(
    () => (progress ? eventsAhead(reports, progress.snap.alongM) : []),
    [reports, progress],
  );
  const shown = useMemo(() => (route ? shownAhead(allAhead, route.shape) : []), [route, allAhead]);
  const ahead = shown[0];
  const allAheadRef = useRef(allAhead);
  allAheadRef.current = allAhead;
  useEffect(() => {
    if (!progress || progress.snap.distanceM > OFF_ROUTE_M || routeStatus !== "ready") return;
    if ((fix?.accuracyM ?? 0) >= OFF_ROUTE_M) return;
    const next = reportToSay(shown, announced.current, Date.now());
    if (!next) return;
    // Leave room for spoken turns only in full guidance. A report that is still ahead
    // when the driver turns sound back on, or a voice loads, can still be heard.
    if (mode === "muted" || !voice || speaking()) return;
    if (mode === "full" && progress.distanceToNext < 400) return;
    for (const id of recordsOf(next, shown)) announced.current.add(id);
    const { event } = next;
    const distance = formatSpokenDistance(next.aheadM);
    speak(
      !isClosedRoad(event)
        ? tSpeech("trafficAhead", { what: eventTitle(event, tSpeech), distance })
        : event.road
          ? tSpeech("roadClosedAheadOn", { road: event.road, distance })
          : tSpeech("roadClosedAhead", { distance }),
      speech.current,
      { alert: true },
    );
  }, [shown, progress, mode, voice, routeStatus, fix?.accuracyM, formatSpokenDistance]);

  // Now and then: would the router, with the traffic of now, take another way that is clearly
  // faster? Then switch to it (no tap needed while driving) and say so.
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const visits = useMemo(
    () => waypoints.map((w) => w && (charging?.get(w) ?? w.visit)),
    [waypoints, charging],
  );
  const tripRef = useRef({
    waypoints,
    visits,
    options,
    routeStatus,
    routes,
    selectedRoute,
    arrivedOn,
  });
  tripRef.current = { waypoints, visits, options, routeStatus, routes, selectedRoute, arrivedOn };
  const gpsProblemRef = useRef(gps.problem);
  gpsProblemRef.current = gps.problem;
  useEffect(() => {
    if (!route || !motorised || route.departAt !== undefined) return;
    const controller = new AbortController();
    let soon: ReturnType<typeof setTimeout> | undefined;
    // one check at a time: the recheck after a closure and the regular one must not both ask
    let asking = false;
    const check = () => {
      if (asking) return;
      const p = progressRef.current;
      const here = fixRef.current;
      const trip = tripRef.current;
      if (!p || !here || trip.routeStatus !== "ready" || p.snap.distanceM > OFF_ROUTE_M) return;
      if (trip.arrivedOn === route) return;
      // no position right now: the last one says nothing about where the car is
      if (gpsProblemRef.current) return;
      // a closure on the way ahead: any way round it, whatever the times say (and without
      // them: timing the current route goes round the closed road); also close to the end
      const closures = closuresAhead(allAheadRef.current);
      if (!closures.length && p.remainingM < FASTER_MIN_REMAINING_M) return;
      const start: Place = {
        id: "my-location",
        name: t("myLocation"),
        lngLat: p.snap.point,
        isMyLocation: true,
      };
      const reachedAsked = reached.current.shape === route.shape ? reached.current.n : 0;
      // a new route would go back to a stop this one has behind it: not before the answer
      if (reached.current.shape === route.shape && reached.current.held) return;
      const rest = tripFrom(start, trip.waypoints, reachedAsked);
      const points = rest.flatMap((w) => (w ? [w.lngLat] : []));
      if (points.length < 2) return;
      // an alternative the driver picked on purpose: only a gain beyond its own extra time
      const { fastest } = routeChoices(trip.routes);
      const chosenGapS =
        fastest === undefined ? 0 : route.timeS - (trip.routes[fastest]?.timeS ?? route.timeS);
      const remainingShape = route.shape.slice(p.snap.index);
      remainingShape[0] = p.snap.point;
      // both with the traffic of now: the planned times of the current route say nothing
      // about a jam that built up on it since
      // … and with the stays ahead: a jam behind a long one is gone by then, on both
      const waitsS = waits(
        timesAhead(p.remainingS, route.legTimesS ?? [], trip.visits, reachedAsked, Date.now()),
      );
      asking = true;
      const when = { arriveBy: false, waitsS };
      const fresh = fetchLiveRoute(points, "auto", trip.options, controller.signal, when, {
        underway: true,
      });
      const stops = stopShapeIndices(route.maneuvers, p.snap.index);
      // without it a closure can still be gone round
      const left = fetchLiveTimeS(
        remainingShape,
        route.costing,
        trip.options,
        stops,
        controller.signal,
        undefined,
        true,
        // (from the end: a stop counts as reached a little before its point on the route)
        waitsS.slice(-stops.length - 1, -1),
      ).catch(() => undefined);
      // the next check may ask when both of this one's requests are over
      void Promise.allSettled([fresh, left]).then(() => {
        asking = false;
      });
      Promise.all([fresh, left])
        .then(([candidate, remainingS]) => {
          const now = progressRef.current;
          // navigation ended (or the route changed) while asking: nothing to switch
          if (controller.signal.aborted) return;
          if (!now || tripRef.current.routeStatus !== "ready") return;
          // Never switch unasked to a route that may be closed (as on Android).
          if (candidate.timeRestricted || candidate.passesClosure) return;
          // the position was lost while asking: the answer starts where the car no longer is
          if (gpsProblemRef.current) return;
          // … or the car left the route, or is at or past where the other way branches off:
          // it must be on the stretch both share, onwards from here, with the turn-off as
          // far ahead as a turn is first told: time to hear of the change and to change
          // lanes (a ramp 30 m beside the motorway is not one the car can still take)
          if (now.snap.distanceM > OFF_ROUTE_M) return;
          const speed = fixRef.current?.speedMps ?? 13;
          const lead = Math.max(400, speed * 25);
          if (!canStillFollow(candidate.shape, route.shape, now.snap.point, lead)) {
            // In a town the way round a closure often leaves at the next junction: too
            // close this time, but a closure does not wait three minutes. From further on
            // the answer may leave the route far enough ahead.
            if (closures.length && !simulate) {
              clearTimeout(soon);
              soon = setTimeout(check, CLOSURE_RECHECK_MS);
            }
            return;
          }
          let saving: number | undefined;
          if (
            closures.length &&
            avoidsClosures(
              closures,
              candidate.shape,
              remainingShape,
              trip.selectedRoute === (fastest ?? 0),
            )
          )
            saving = Number.POSITIVE_INFINITY;
          // no way round (or the bridge is beside our road): faster by the times, if at all
          else if (
            remainingS !== undefined &&
            !candidate.speedIncomplete &&
            !candidate.trafficIncomplete
          )
            saving = worthSwitching({
              remainingS,
              remainingShape,
              candidateTimeS: candidate.timeS,
              candidateShape: candidate.shape,
              chosenGapS,
            });
          if (saving === undefined) return;
          // a stop reached while asking: the answer goes to it again (asked anew, soon if a
          // closure waits ahead)
          const counted = reached.current.shape === route.shape ? reached.current : undefined;
          if ((counted?.n ?? 0) !== reachedAsked || counted?.held) {
            if (closures.length && !simulate) {
              clearTimeout(soon);
              soon = setTimeout(check, CLOSURE_RECHECK_MS);
            }
            return;
          }
          // the way just looked up, as it is: asking again could bring another one
          rerouted.current = true;
          dispatch({ type: "takeRoute", waypoints: rest, route: candidate });
          setFaster({ savingS: saving, until: Date.now() + FASTER_NOTICE_MS });
          queueTurnsUntil.current = Date.now() + NOTICE_SPEECH_MS;
          speak(
            Number.isFinite(saving)
              ? tSpeech("fasterRouteSpoken", { min: Math.round(saving / 60) })
              : tSpeech(closures.some(isClosedRoad) ? "closedAheadSpoken" : "closureAheadSpoken"),
            speech.current,
            { alert: true, interrupt: false },
          );
        })
        .catch(() => {}); // no answer: keep the route, try again next time
    };
    const timer = setInterval(check, simulate ? FASTER_CHECK_SIMULATED_MS : FASTER_CHECK_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(soon);
      controller.abort();
    };
  }, [route, motorised, simulate, dispatch]);
  useEffect(() => {
    if (!faster) return;
    const timer = setTimeout(() => setFaster(undefined), Math.max(0, faster.until - Date.now()));
    return () => clearTimeout(timer);
  }, [faster]);

  // a reroute that failed (no connection): try again from where we are now, less and less often
  const retries = useRef(0);
  useEffect(() => {
    if (routeStatus === "ready") retries.current = 0;
    if (routeStatus !== "error" && routeStatus !== "no-route" && routeStatus !== "too-far") return;
    const delay = RETRY_MS[Math.min(retries.current, RETRY_MS.length - 1)];
    const timer = setTimeout(() => {
      retries.current += 1;
      const here = fixRef.current;
      if (here) {
        rerouted.current = true;
        dispatch({
          type: "reroute",
          waypoints: [
            { id: "my-location", name: t("myLocation"), lngLat: here.lngLat, isMyLocation: true },
            ...waypoints.slice(1),
          ],
        });
      }
      dispatch({ type: "retryRoutes" });
    }, delay);
    return () => clearTimeout(timer);
  }, [routeStatus, dispatch, waypoints]);

  // Not only along the route: an off-route fix snaps to the end too (300 m past the
  // destination is "0 m to go" on the route). The fix must really be there, and be precise.
  const fromEndM = fix && routeEnd ? distanceM(fix.lngLat, routeEnd) : Number.POSITIVE_INFINITY;
  const arrivedNow =
    progress !== undefined &&
    // the route must be the one being driven: while a new one is asked for, its end may be
    // across a canal from the road the car is on; and the fix must be on it (one that snaps
    // to its end from the other bank, too vague to ask for a new route, is not an arrival)
    routeStatus === "ready" &&
    progress.snap.distanceM <= OFF_ROUTE_M &&
    progress.remainingM < ARRIVAL_M &&
    (fix?.accuracyM ?? 0) <= ARRIVAL_MAX_ACCURACY_M &&
    fromEndM <= Math.max(ARRIVAL_RADIUS_M, fix?.accuracyM ?? 0);
  if (arrivedNow && route && arrivedOn !== route) setArrivedOn(route);
  const arrived = arrivedNow || (route !== undefined && arrivedOn === route);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per arrival, even if units change
  useEffect(() => {
    // after what is being said, not cutting it off (a "stop reached" of the last stop just
    // before the end may still be spoken)
    if (!arrived) return;
    const message = endsShort
      ? tSpeech("routeEndsShort", { distance: formatSpokenDistance(gap) })
      : tSpeech("arrived");
    speak(message, speech.current, { interrupt: false });
  }, [arrived]);

  // arrived by car/motorbike: remember where it is parked (on this device only)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per arrival
  useEffect(() => {
    if (!arrived || !fix || !route || !isMotorised(route.costing) || route.costing === "truck")
      return;
    writeStored("parking", { lngLat: fix.lngLat, at: new Date().toISOString() });
  }, [arrived]);

  const question = arrived ? undefined : asked;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per stop
  useEffect(() => {
    if (question)
      speak(tSpeech("stopVisited", { name: question.name }), speech.current, { interrupt: false });
  }, [question?.lngLat.join()]);

  const next = progress?.next;
  const zoneAt = useZoneAt();
  // on the clock of the destination: a drive to Finland arrives on Finnish time
  // with the stays at the stops ahead
  const times = progress
    ? timesAhead(progress.remainingS, route?.legTimesS ?? [], visits, behind + held, Date.now())
    : [];
  const etaMs = times.at(-1)?.arrive ?? 0;
  // As on Android, the duration includes automatic charges. Manual stays affect only the clock.
  // While rerouting the waypoints may already be shorter than the route we still show.
  const chargingMin = charging
    ? waypoints
        .slice(1 - times.length, -1)
        .reduce((sum, w) => sum + ((w && charging.get(w)?.stayMin) ?? 0), 0)
    : 0;
  const etaZone = destination?.lngLat ? zoneAt(destination.lngLat) : undefined;
  const etaTime = progress ? formatTime(etaMs, etaZone) : "";
  const eta =
    progress && etaZone && isElsewhere(etaMs, etaZone) ? (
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
  const limit =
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
  const scene =
    immersive &&
    live &&
    following &&
    !arrived &&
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
            <button type="button" className="action" onClick={() => answerStop(true)}>
              {t("signYes")}
            </button>
            <button type="button" className="action" onClick={() => answerStop(false)}>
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
        ) : !live ? null : next ? (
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
        {lanes && !arrived && live ? (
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
        {faster && !arrived ? (
          <div className="nav-status nav-faster" role="status">
            <Icon name="directions" size={18} />{" "}
            {Number.isFinite(faster.savingS)
              ? t("fasterRoute", { min: Math.round(faster.savingS / 60) })
              : t("closedAhead")}
          </div>
        ) : null}
        {ahead && !arrived ? (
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
        !arrived &&
        live &&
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
          limit={limit}
          speedMps={fix?.speedMps}
          mph={!!progress && mphAt(route?.mph, progress.snap.index)}
        />
      ) : null}

      <div className="nav-footer">
        {arrived && endsShort ? null : progress ? (
          <div className="nav-eta">
            <strong>{eta}</strong>
            <span>
              {formatDuration(progress.remainingS + chargingMin * 60)} ·{" "}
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
            getReached={() => (reached.current.shape === route.shape ? reached.current.n : 0)}
            onAdd={(via, candidate) => {
              rerouted.current = true;
              // (a stop asked about is ahead again on this route)
              const doubted = waypoints.slice(1, -1).slice(behind, behind + held);
              if (held) setMaybeVisited(doubted.filter((w) => w !== null));
              dispatch({ type: "takeRoute", waypoints: via, route: candidate });
            }}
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
              fix &&
              route &&
              progress &&
              progress.remainingM < PARK_ON_END_M &&
              fromEndM < PARK_ON_END_M &&
              isMotorised(route.costing) &&
              route.costing !== "truck"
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
