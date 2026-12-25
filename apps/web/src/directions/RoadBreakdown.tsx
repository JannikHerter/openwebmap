import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDuration } from "../lib/format.ts";
import { cumulative, pointAlong } from "../lib/geo.ts";
import { type MessageKey, t, tn } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { type Breakdown, fetchRoadBreakdown, type RoadBreakdown } from "./routeDetails.ts";
import {
  coversRoute,
  fetchUsualRide,
  isMotorised,
  type Route,
  type RouteOptions,
  recentRoute,
} from "./valhalla.ts";

const LABELS: Record<string, MessageKey> = {
  paved: "surfacePaved",
  compacted: "surfaceCompacted",
  unpaved: "surfaceUnpaved",
  unknown: "surfaceUnknown",
  cycleway: "roadCycleway",
  quiet: "roadQuiet",
  main: "roadMain",
  path: "roadPath",
  motorway: "roadMotorway",
  local: "roadLocal",
  sac0: "sacPartNone",
  sac1: "sacPartT1",
  sac2: "sacPartT2",
  sac3: "sacPartT3",
};

const SAC_NAMES: MessageKey[] = ["sac1", "sac2", "sac3", "sac4", "sac5", "sac6"];

/** "T3 · Demanding mountain hiking" for SAC level 3. */
export function sacLabel(level: number): string {
  return `T${level} · ${t(SAC_NAMES[level - 1] ?? "sac1")}`;
}

/**
 * One whole split into parts: a thin segmented bar (series colours in fixed slot order,
 * "unknown" neutral) and a legend with name, share and distance — the legend carries the
 * values, so colour is never the only cue.
 */
function SegmentedBar({
  title,
  parts,
  labels = LABELS,
  minShare = 0.005,
}: {
  title: string;
  parts: Breakdown;
  labels?: Record<string, MessageKey>;
  /** Parts smaller than this share are left out (a few metres of a kind say nothing). */
  minShare?: number;
}) {
  const { formatDistance } = useDistances();
  const total = parts.reduce((sum, p) => sum + p.meters, 0);
  if (total <= 0) return null;
  const shown = parts.filter((p) => p.meters > 0 && p.meters / total >= minShare);
  const slot = (key: string, i: number) => (key === "unknown" ? "neutral" : String(i + 1));
  return (
    <figure className="breakdown">
      <figcaption>{title}</figcaption>
      <div className="breakdown-bar" aria-hidden="true">
        {parts.map((p, i) =>
          p.meters > 0 && p.meters / total >= minShare ? (
            <span
              key={p.key}
              className={`series-${slot(p.key, i)}`}
              style={{ flexGrow: p.meters }}
              title={`${t(labels[p.key] ?? "surfaceUnknown")}: ${Math.round((p.meters / total) * 100)} %`}
            />
          ) : null,
        )}
      </div>
      <ul className="breakdown-legend">
        {shown.map((p) => (
          <li key={p.key}>
            <span className={`swatch series-${slot(p.key, parts.indexOf(p))}`} aria-hidden="true" />
            {t(labels[p.key] ?? "surfaceUnknown")}{" "}
            <span className="muted">
              {Math.round((p.meters / total) * 100)} % · {formatDistance(p.meters)}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

// Every new route gets a new shape, even on Refresh. Keep a successful trace only as
// long as its exact line lives, including when its "via" label arrives separately.
const breakdowns = new WeakMap<
  Route["shape"],
  { requested: number; hikeDifficulty?: number; data: RoadBreakdown }
>();

/**
 * Surface (bike/walk) and way types of the selected route; on a hike also the hardest path
 * and the distance per SAC grade.
 */
export function RoadBreakdownChart({
  route,
  hikeDifficulty,
  wishes,
}: {
  route: Route;
  /** Set on a hike: its SAC limit. */
  hikeDifficulty?: number;
  /** Set on a ride that avoids something: the trip, to compare it with the usual way. */
  wishes?: BikeTrip;
}) {
  const [data, setData] = useState<RoadBreakdown | undefined>();
  const { id, shape, costing, maneuvers, lengthM } = route;
  useEffect(() => {
    const remember = id !== "track" && !isMotorised(costing);
    const requested = Date.now();
    const last = remember && breakdowns.get(shape);
    if (last && last.hikeDifficulty === hikeDifficulty && recentRoute(last.requested, requested)) {
      setData(last.data);
      return;
    }
    setData(undefined);
    const controller = new AbortController();
    fetchRoadBreakdown({ shape, costing, maneuvers }, controller.signal, hikeDifficulty)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (remember && data) {
          const tracedM = data.roads.reduce((sum, part) => sum + part.meters, 0);
          if (coversRoute(lengthM, tracedM))
            breakdowns.set(shape, { requested, hikeDifficulty, data });
        }
        setData(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [id, shape, costing, maneuvers, lengthM, hikeDifficulty]);
  useRouteSignals(route, data?.signals);
  // (here, not in the line: another alternative of the same trip has the same usual ride)
  const usual = useUsualRide(id === "track" ? undefined : wishes);
  if (!data) return null;
  const motorised = isMotorised(route.costing);
  return (
    <div className="breakdowns">
      {data.signals.length && route.costing !== "pedestrian" ? (
        <p className="fact route-signals">
          <Icon name="traffic-light" size={16} />
          <span>{tn("trafficLights", data.signals.length)}</span>
        </p>
      ) : null}
      {usual ? <UsualRide now={rideFacts(route, data)} usual={usual} /> : null}
      <SegmentedBar
        title={t("roadTypes")}
        parts={data.roads}
        // on foot the "cycleway" class is mostly footways
        labels={route.costing === "pedestrian" ? { ...LABELS, cycleway: "roadFootway" } : LABELS}
      />
      {!motorised ? <SegmentedBar title={t("surface")} parts={data.surface} /> : null}
      {hikeDifficulty !== undefined ? (
        <Difficulty hardest={data.hardestSac} parts={data.difficulty} />
      ) : null}
    </div>
  );
}

interface BikeTrip {
  waypoints: Array<Place | null>;
  options: RouteOptions;
}

/** What tells two rides apart: seconds, and metres on main roads, off asphalt and uphill. */
function rideFacts({ timeS, elevation }: Route, { roads, surface }: RoadBreakdown) {
  const of = (parts: Breakdown, ...keys: string[]) =>
    parts.reduce((sum, p) => sum + (keys.includes(p.key) ? p.meters : 0), 0);
  return {
    timeS,
    mainM: of(roads, "main"),
    unpavedM: of(surface, "compacted", "unpaved"),
    climbM: elevation?.ascentM,
  };
}

type RideFacts = ReturnType<typeof rideFacts>;

/** The trip's ride with nothing avoided, asked for once per trip. */
function useUsualRide(wishes: BikeTrip | undefined) {
  const [usual, setUsual] = useState<RideFacts>();
  const trip = wishes && JSON.stringify([wishes.waypoints.map((w) => w?.lngLat), wishes.options]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: trip stands for the wishes
  useEffect(() => {
    setUsual(undefined);
    if (!wishes) return;
    const { waypoints, options } = wishes;
    const controller = new AbortController();
    const { signal } = controller;
    const stops = waypoints.flatMap((w) => (w ? [w.lngLat] : []));
    fetchUsualRide(stops, options, signal)
      .then(async (ride) => {
        const its = ride && (await fetchRoadBreakdown(ride, signal));
        if (its && !signal.aborted) setUsual(rideFacts(ride, its));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [trip]);
  return usual;
}

/**
 * What avoiding busy roads or unpaved ways changes on this trip. The options are wishes: on 28
 * of 71 test trips the usual way was the quiet one already, on others it costs a detour.
 */
function UsualRide({ now, usual }: { now: RideFacts; usual: RideFacts }) {
  const { formatDistance } = useDistances();
  const change = (
    by: number,
    least: number,
    format: (value: number) => string,
    label?: MessageKey,
  ) =>
    Math.abs(by) < least
      ? []
      : [`${label ? `${t(label)} ` : ""}${by < 0 ? "−" : "+"}${format(Math.abs(by))}`];
  const changes = [
    ...change(now.timeS - usual.timeS, 30, formatDuration),
    ...change(now.mainM - usual.mainM, 100, formatDistance, "roadMain"),
    ...change(now.unpavedM - usual.unpavedM, 100, formatDistance, "surfaceNotPaved"),
    ...(now.climbM === undefined || usual.climbM === undefined
      ? []
      : change(now.climbM - usual.climbM, 10, (m) => `${m} m`, "climb")),
  ].join(" · ");
  return (
    <p className="fact usual-ride">
      <Icon name="bike" size={16} />
      <span>{changes ? t("comparedToUsual", { changes }) : t("likeUsual")}</span>
    </p>
  );
}

/** A hike's hardest path and its distance per SAC grade. */
function Difficulty({ hardest, parts }: { hardest: number; parts: Breakdown }) {
  return (
    <>
      <p className="fact route-difficulty">
        <Icon name="mountain" size={16} />
        <span>
          {hardest > 0 ? t("hardestPath", { level: sacLabel(hardest) }) : t("noGradedPaths")}
        </span>
      </p>
      {/* every grade, however short: 40 m of T3 on a 10 km hike matter */}
      {hardest > 0 ? (
        <SegmentedBar title={t("hikeDifficultyParts")} parts={parts} minShare={0} />
      ) : null}
    </>
  );
}

const SIGNALS_SOURCE = "owm-route-signals";
const SIGNAL_IMAGE = "owm-route-signal";
/** The routes' travel-time pills (RouteLayer.tsx). */
const ROUTE_TIME_LAYER = "owm-route-time";

/**
 * A traffic light, 12 × 24 px: dark housing in a white rim (seen on light and dark maps) with
 * red, amber and green lamps. A dot looked like the route's destination pin (Android:
 * MapController `signalBitmap`).
 */
function addSignalImage(map: MapLibreMap) {
  if (map.hasImage(SIGNAL_IMAGE)) return;
  const r = 2; // pixel ratio
  const canvas = document.createElement("canvas");
  canvas.width = 12 * r;
  canvas.height = 24 * r;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.roundRect(0, 0, 12 * r, 24 * r, 4 * r);
  ctx.fill();
  ctx.fillStyle = "#1f2937";
  ctx.beginPath();
  ctx.roundRect(1.5 * r, 1.5 * r, 9 * r, 21 * r, 3 * r);
  ctx.fill();
  for (const [color, y] of [
    ["#ef4444", 6],
    ["#facc15", 12],
    ["#22c55e", 18],
  ] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(6 * r, y * r, 2.6 * r, 0, Math.PI * 2);
    ctx.fill();
  }
  map.addImage(SIGNAL_IMAGE, ctx.getImageData(0, 0, 12 * r, 24 * r), { pixelRatio: r });
}

/** The traffic lights of the selected route as small traffic-light icons on the map (from zoom 13). */
function useRouteSignals(route: Route, signals: number[] | undefined) {
  const map = useMap();
  useEffect(() => {
    if (!map || !signals?.length || route.costing === "pedestrian") return;
    const cum = cumulative(route.shape);
    const data = {
      type: "FeatureCollection" as const,
      features: signals.flatMap((m) => {
        const p = pointAlong(route.shape, cum, m)?.point;
        return p
          ? [
              {
                type: "Feature" as const,
                properties: {},
                geometry: { type: "Point" as const, coordinates: p },
              },
            ]
          : [];
      }),
    };
    const add = () => {
      addSignalImage(map);
      const source = map.getSource(SIGNALS_SOURCE) as GeoJSONSource | undefined;
      if (source) return source.setData(data);
      map.addSource(SIGNALS_SOURCE, { type: "geojson", data });
      // under the routes' travel-time pills, which would otherwise be hidden behind a light
      const before = map.getLayer(ROUTE_TIME_LAYER) ? ROUTE_TIME_LAYER : undefined;
      map.addLayer(
        {
          id: SIGNALS_SOURCE,
          type: "symbol",
          source: SIGNALS_SOURCE,
          minzoom: 13,
          layout: {
            "icon-image": SIGNAL_IMAGE,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.5, 17, 0.9],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        },
        before,
      );
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      if (map.getLayer(SIGNALS_SOURCE)) map.removeLayer(SIGNALS_SOURCE);
      if (map.getSource(SIGNALS_SOURCE)) map.removeSource(SIGNALS_SOURCE);
    };
  }, [map, route.shape, route.costing, signals]);
}
