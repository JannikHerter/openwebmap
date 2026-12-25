import type * as maplibregl from "maplibre-gl";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import type { ElevationProfile, Route } from "./valhalla.ts";

const W = 300;
const H = 72;

/** The elevation profile of a bike or walking route. */
export function ElevationChart({ route }: { route: Route }) {
  const { shape, elevation } = route;
  const cum = useMemo(() => (elevation ? cumulative(shape) : []), [shape, elevation]);
  if (!elevation) return null;
  const { distancesM } = elevation;
  const scale = (cum.at(-1) ?? 0) / (distancesM.at(-1) || 1);
  return (
    <ProfileChart
      profile={elevation}
      pointOf={(i) => pointAlong(shape, cum, (distancesM[i] ?? 0) * scale).point}
    />
  );
}

/**
 * Heights along a line: one series as a 2px line over a light wash,
 * a hairline baseline, min/max labels in text colours. Hovering (or touching) shows a
 * crosshair with distance + height and a marker at that point on the map (`pointOf` a sample).
 * `starts`: the samples a new line begins at, after a gap in a track.
 */
export function ProfileChart({
  profile,
  pointOf,
  starts,
}: {
  profile: ElevationProfile;
  pointOf: (sample: number) => LngLat | undefined;
  starts?: readonly number[];
}) {
  const { formatDistance } = useDistances();
  const map = useMap();
  const [hover, setHover] = useState<number | undefined>();
  const marker = useRef<maplibregl.Marker | null>(null);
  const point = hover === undefined ? undefined : pointOf(hover);
  // a new profile (another track, the file's heights) may have fewer samples
  // biome-ignore lint/correctness/useExhaustiveDependencies: only then
  useEffect(() => setHover(undefined), [profile]);

  const geometry = useMemo(() => {
    const { distancesM: xs, heightsM: ys } = profile;
    const total = xs[xs.length - 1] ?? 1;
    const min = Math.min(...ys);
    const max = Math.max(...ys);
    // at least 40 m of vertical range so flat routes look flat, not dramatic
    const span = Math.max(40, max - min);
    const floor = min - span * 0.1;
    const top = floor + span * 1.2;
    const x = (d: number) => (d / total) * W;
    const y = (h: number) => H - ((h - floor) / (top - floor)) * H;
    const line = xs.map((d, i) => `${x(d).toFixed(1)},${y(ys[i] ?? 0).toFixed(1)}`);
    const breaks = new Set(starts);
    return {
      line: line.map((at, i) => `${!i || breaks.has(i) ? "M" : "L"}${at}`).join(""),
      area: `M${line.join("L")}L${W},${H}L0,${H}Z`,
      min,
      max,
      total,
      x,
      y,
    };
  }, [profile, starts]);

  // map marker at the hovered point
  useEffect(() => {
    if (!map || !point) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    if (!marker.current) {
      const el = document.createElement("div");
      el.className = "marker elevation-marker";
      marker.current = new gl.Marker({ element: el }).setLngLat(point).addTo(map);
    } else marker.current.setLngLat(point);
  }, [map, point?.[0], point?.[1]]);
  useEffect(
    () => () => {
      marker.current?.remove();
    },
    [],
  );

  const summary = t("elevationSummary", { up: profile.ascentM, down: profile.descentM });

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const d = ((e.clientX - rect.left) / rect.width) * geometry.total;
    // The last interval of each leg can be shorter. Switch samples at their midpoint.
    setHover(profile.distancesM.findIndex((x, i, xs) => d < (x + (xs[i + 1] ?? Infinity)) / 2));
  };

  const hx = hover !== undefined ? geometry.x(profile.distancesM[hover] ?? 0) : undefined;
  const hy = hover !== undefined ? geometry.y(profile.heightsM[hover] ?? 0) : undefined;

  return (
    <figure className="elevation">
      <figcaption>
        <span>{t("elevationProfile")}</span>
        <span className="muted">{summary}</span>
      </figcaption>
      {/* the route runs left to right, as the pointer and the profile do, in every language */}
      <div className="elevation-plot" dir="ltr">
        <div className="elevation-y" aria-hidden="true">
          <span>{Math.round(geometry.max)} m</span>
          <span>{Math.round(geometry.min)} m</span>
        </div>
        <div className="elevation-svg">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${t("elevationProfile")}: ${summary}, ${Math.round(geometry.min)}–${Math.round(geometry.max)} m`}
            onPointerMove={onMove}
            onPointerDown={onMove}
            onPointerLeave={() => setHover(undefined)}
          >
            <path d={geometry.area} className="elevation-area" />
            <path d={geometry.line} className="elevation-line" vectorEffect="non-scaling-stroke" />
            <line
              x1="0"
              x2={W}
              y1={H - 0.5}
              y2={H - 0.5}
              className="elevation-axis"
              vectorEffect="non-scaling-stroke"
            />
            {hx !== undefined && hy !== undefined ? (
              <>
                <line
                  x1={hx}
                  x2={hx}
                  y1="0"
                  y2={H}
                  className="elevation-crosshair"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={hx}
                  cy={hy}
                  r="3.5"
                  className="elevation-dot"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : null}
          </svg>
          {hover !== undefined && hx !== undefined ? (
            <span
              className="elevation-tooltip"
              style={{ left: `${Math.min(80, Math.max(20, (hx / W) * 100))}%` }}
            >
              {/* each with its own direction: "2.3 كم" next to "42 m" in Arabic */}
              <bdi>{formatDistance(profile.distancesM[hover] ?? 0)}</bdi> ·{" "}
              <bdi>{Math.round(profile.heightsM[hover] ?? 0)} m</bdi>
            </span>
          ) : null}
        </div>
      </div>
      <div className="elevation-x muted" dir="ltr">
        <span>0</span>
        <span>{formatDistance(geometry.total)}</span>
      </div>
    </figure>
  );
}
