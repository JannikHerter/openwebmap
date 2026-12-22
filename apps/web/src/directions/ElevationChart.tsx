import type * as maplibregl from "maplibre-gl";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { cumulative, pointAlong } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import type { Route } from "./valhalla.ts";

const W = 300;
const H = 72;

/**
 * Elevation profile of a bike/walking route: one series as a 2px line over a light wash,
 * a hairline baseline, min/max labels in text colours. Hovering (or touching) shows a
 * crosshair with distance + height and a marker at that point on the map.
 */
export function ElevationChart({ route }: { route: Route }) {
  const { formatDistance } = useDistances();
  const profile = route.elevation;
  const map = useMap();
  const [hover, setHover] = useState<number | undefined>();
  const marker = useRef<maplibregl.Marker | null>(null);
  const cum = useMemo(() => (profile ? cumulative(route.shape) : []), [route.shape, profile]);

  const geometry = useMemo(() => {
    if (!profile) return undefined;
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
    const line = xs.map((d, i) => `${i ? "L" : "M"}${x(d).toFixed(1)},${y(ys[i] ?? 0).toFixed(1)}`);
    return {
      line: line.join(""),
      area: `${line.join("")}L${W},${H}L0,${H}Z`,
      min,
      max,
      total,
      x,
      y,
    };
  }, [profile]);

  // map marker at the hovered point
  useEffect(() => {
    if (!map || hover === undefined || !profile) {
      marker.current?.remove();
      marker.current = null;
      return;
    }
    const along =
      (profile.distancesM[hover] ?? 0) * ((cum[cum.length - 1] ?? 0) / (geometry?.total || 1));
    const { point } = pointAlong(route.shape, cum, along);
    if (!marker.current) {
      const el = document.createElement("div");
      el.className = "marker elevation-marker";
      marker.current = new gl.Marker({ element: el }).setLngLat(point).addTo(map);
    } else marker.current.setLngLat(point);
  }, [map, hover, profile, route.shape, cum, geometry]);
  useEffect(
    () => () => {
      marker.current?.remove();
    },
    [],
  );

  if (!profile || !geometry) return null;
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
