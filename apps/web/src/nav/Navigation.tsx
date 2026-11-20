import * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { isArrival, maneuverIcon } from "../directions/maneuvers.ts";
import type { Route } from "../directions/valhalla.ts";
import { formatDistance, formatDuration, formatTime } from "../lib/format.ts";
import { bearingDeg, cumulative, type LngLat, pointAlong, snapToLine } from "../lib/geo.ts";
import { locale, t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

const OFF_ROUTE_M = 50;
const OFF_ROUTE_FIXES = 3;
const ARRIVAL_M = 25;

interface Fix {
  lngLat: LngLat;
  speedMps?: number;
  accuracyM?: number;
}

function speak(text: string | undefined, muted: boolean) {
  if (!text || muted || typeof speechSynthesis === "undefined") return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = locale;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

/** Simulated GPS moving along the route (for testing: add ?simulate=1 to the URL). */
/**
 * Simulated GPS along the route (`?simulate=1`). With `?simulate=offroute` the simulated car
 * leaves the route once — 150 m sideways from the 6th second on — to test rerouting; after the
 * reroute it follows the new route.
 */
function useSimulatedPosition(
  route: Route | undefined,
  enabled: boolean,
  offRoute: boolean,
  onFix: (fix: Fix) => void,
) {
  const cb = useRef(onFix);
  cb.current = onFix;
  const detourDone = useRef(false);
  useEffect(() => {
    if (!enabled || !route) return;
    const cum = cumulative(route.shape);
    const total = cum[cum.length - 1] ?? 0;
    const speedup = 4;
    const avgSpeed = route.lengthM / Math.max(1, route.timeS);
    let along = 0;
    let tick = 0;
    const detour = offRoute && !detourDone.current;
    const timer = setInterval(() => {
      tick++;
      along = Math.min(total, along + avgSpeed * speedup);
      const { point } = pointAlong(route.shape, cum, along);
      if (detour && tick >= 6) {
        detourDone.current = true;
        // 150 m east of the route — well beyond the 50 m off-route threshold
        const dLon = 150 / (111_320 * Math.cos((point[1] * Math.PI) / 180));
        cb.current({ lngLat: [point[0] + dLon, point[1]], speedMps: avgSpeed, accuracyM: 5 });
        return;
      }
      cb.current({ lngLat: point, speedMps: avgSpeed, accuracyM: 5 });
      if (along >= total) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [route, enabled, offRoute]);
}

function useGeolocation(enabled: boolean, onFix: (fix: Fix) => void) {
  const cb = useRef(onFix);
  cb.current = onFix;
  useEffect(() => {
    if (!enabled || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (pos) =>
        cb.current({
          lngLat: [pos.coords.longitude, pos.coords.latitude],
          ...(pos.coords.speed !== null ? { speedMps: pos.coords.speed } : {}),
          accuracyM: pos.coords.accuracy,
        }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled]);
}

function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    navigator.wakeLock
      ?.request("screen")
      .then((l) => {
        lock = l;
      })
      .catch(() => {});
    return () => {
      void lock?.release();
    };
  }, []);
}

export function Navigation() {
  const map = useMap();
  const { routes, selectedRoute, waypoints, routeStatus } = useAppState();
  const dispatch = useDispatch();
  const route = routes[selectedRoute];
  const simulateParam = useMemo(
    () => new URLSearchParams(window.location.search).get("simulate"),
    [],
  );
  const simulate = simulateParam !== null;
  const [fix, setFix] = useState<Fix | undefined>();
  const [muted, setMuted] = useState(false);
  const offRouteCount = useRef(0);
  const spoken = useRef(new Set<string>());
  const marker = useRef<maplibregl.Marker | null>(null);
  const cum = useMemo(() => (route ? cumulative(route.shape) : []), [route]);
  const total = cum[cum.length - 1] ?? 0;

  useWakeLock();
  useGeolocation(!simulate, setFix);
  useSimulatedPosition(route, simulate, simulateParam === "offroute", setFix);

  // reset per route
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the route changes
  useEffect(() => {
    spoken.current.clear();
    offRouteCount.current = 0;
  }, [route]);

  const progress = useMemo(() => {
    if (!route || !fix) return undefined;
    const snap = snapToLine(route.shape, fix.lngLat);
    if (!snap) return undefined;
    const nextIndex = route.maneuvers.findIndex((m) => m.beginShapeIndex > snap.index);
    const next =
      nextIndex >= 0 ? route.maneuvers[nextIndex] : route.maneuvers[route.maneuvers.length - 1];
    const after = nextIndex >= 0 ? route.maneuvers[nextIndex + 1] : undefined;
    const distanceToNext = next
      ? Math.max(0, (cum[next.beginShapeIndex] ?? total) - snap.alongM)
      : 0;
    const remainingM = Math.max(0, total - snap.alongM);
    const remainingS = route.timeS * (remainingM / Math.max(1, total));
    const a = route.shape[snap.index] as LngLat;
    const b = (route.shape[snap.index + 1] ?? a) as LngLat;
    return {
      snap,
      next,
      nextIndex,
      after,
      distanceToNext,
      remainingM,
      remainingS,
      bearing: bearingDeg(a, b),
    };
  }, [route, fix, cum, total]);

  // camera + position marker
  useEffect(() => {
    if (!map || !fix) return;
    const position =
      progress && progress.snap.distanceM < OFF_ROUTE_M ? progress.snap.point : fix.lngLat;
    if (!marker.current) {
      const el = document.createElement("div");
      el.className = "marker nav-position";
      marker.current = new maplibregl.Marker({ element: el, rotationAlignment: "map" })
        .setLngLat(position)
        .addTo(map);
    }
    marker.current.setLngLat(position).setRotation(progress?.bearing ?? 0);
    const fast = (fix.speedMps ?? 0) > 22;
    map.easeTo({
      center: position,
      bearing: progress?.bearing ?? map.getBearing(),
      pitch: 50,
      zoom: fast ? 15.5 : 17,
      padding: { top: Math.round(window.innerHeight * 0.45), bottom: 80, left: 0, right: 0 },
      duration: 900,
    });
  }, [map, fix, progress]);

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

  // voice prompts
  useEffect(() => {
    if (!progress?.next || !route) return;
    const { next, nextIndex, distanceToNext } = progress;
    const speed = fix?.speedMps ?? 13;
    const key = `${route.id}:${nextIndex}`;
    if (distanceToNext < Math.max(60, speed * 7) && !spoken.current.has(`${key}:pre`)) {
      spoken.current.add(`${key}:pre`);
      spoken.current.add(`${key}:alert`);
      speak(next.verbalPre ?? next.instruction, muted);
    } else if (
      distanceToNext < Math.max(400, speed * 25) &&
      distanceToNext > 150 &&
      !spoken.current.has(`${key}:alert`)
    ) {
      spoken.current.add(`${key}:alert`);
      speak(next.verbalAlert, muted);
    }
  }, [progress, route, fix, muted]);

  // off-route detection → reroute from the current position
  useEffect(() => {
    if (!progress || !fix || routeStatus !== "ready") return;
    if (progress.snap.distanceM > OFF_ROUTE_M && (fix.accuracyM ?? 0) < OFF_ROUTE_M) {
      offRouteCount.current++;
      if (offRouteCount.current >= OFF_ROUTE_FIXES) {
        offRouteCount.current = 0;
        speak(t("rerouting"), muted);
        dispatch({
          type: "setWaypoint",
          index: 0,
          place: {
            id: "my-location",
            name: t("myLocation"),
            lngLat: fix.lngLat,
            isMyLocation: true,
          },
        });
      }
    } else {
      offRouteCount.current = 0;
    }
  }, [progress, fix, routeStatus, dispatch, muted]);

  const arrived = progress !== undefined && progress.remainingM < ARRIVAL_M;
  useEffect(() => {
    if (arrived) speak(t("arrived"), muted);
  }, [arrived, muted]);

  const next = progress?.next;
  const destination = waypoints[waypoints.length - 1];

  return (
    <section className="navigation" aria-label={t("start")}>
      <div className="nav-banner" aria-live="polite">
        {routeStatus !== "ready" ? (
          <div className="nav-instruction">{t("rerouting")}</div>
        ) : arrived ? (
          <div className="nav-instruction">
            <Icon name="arrive" size={36} />
            <div>
              <div className="nav-main">{t("arrived")}</div>
              {destination ? <div className="nav-sub">{destination.name}</div> : null}
            </div>
          </div>
        ) : next ? (
          <div className="nav-instruction">
            <Icon name={maneuverIcon(next.type)} size={40} />
            <div>
              <div className="nav-distance">{formatDistance(progress?.distanceToNext ?? 0)}</div>
              <div className="nav-main">{next.instruction}</div>
            </div>
          </div>
        ) : (
          <div className="nav-instruction">{t("routing")}</div>
        )}
        {progress?.after &&
        !arrived &&
        !isArrival(next?.type ?? 0) &&
        progress.distanceToNext < 600 ? (
          <div className="nav-then">
            {t("thenLabel")} <Icon name={maneuverIcon(progress.after.type)} size={18} />
          </div>
        ) : null}
      </div>

      <div className="nav-footer">
        {progress ? (
          <div className="nav-eta">
            <strong>{formatTime(new Date(Date.now() + progress.remainingS * 1000))}</strong>
            <span>
              {formatDuration(progress.remainingS)} · {formatDistance(progress.remainingM)}
            </span>
          </div>
        ) : (
          <div className="nav-eta">{simulate ? t("simulation") : t("locate")}</div>
        )}
        <button
          type="button"
          className="icon-button"
          aria-pressed={muted}
          aria-label={muted ? t("unmute") : t("mute")}
          title={muted ? t("unmute") : t("mute")}
          onClick={() => setMuted((m) => !m)}
        >
          <span aria-hidden="true">{muted ? "🔇" : "🔊"}</span>
        </button>
        <button
          type="button"
          className="action danger"
          onClick={() => dispatch({ type: "stopNavigation" })}
        >
          {t("stopNavigation")}
        </button>
      </div>
    </section>
  );
}
