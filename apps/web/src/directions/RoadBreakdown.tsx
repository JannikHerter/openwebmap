import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useState } from "react";
import { formatDistance } from "../lib/format.ts";
import { cumulative, pointAlong } from "../lib/geo.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";
import { type Breakdown, fetchRoadBreakdown, type RoadBreakdown } from "./routeDetails.ts";
import { isMotorised, type Route } from "./valhalla.ts";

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
};

/**
 * One whole split into parts: a thin segmented bar (series colours in fixed slot order,
 * "unknown" neutral) and a legend with name, share and distance — the legend carries the
 * values, so colour is never the only cue.
 */
function SegmentedBar({
  title,
  parts,
  labels = LABELS,
}: {
  title: string;
  parts: Breakdown;
  labels?: Record<string, MessageKey>;
}) {
  const total = parts.reduce((sum, p) => sum + p.meters, 0);
  if (total <= 0) return null;
  const shown = parts.filter((p) => p.meters / total >= 0.005);
  const slot = (key: string, i: number) => (key === "unknown" ? "neutral" : String(i + 1));
  return (
    <figure className="breakdown">
      <figcaption>{title}</figcaption>
      <div className="breakdown-bar" aria-hidden="true">
        {parts.map((p, i) =>
          p.meters / total >= 0.005 ? (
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

/** Surface (bike/walk) and way types of the selected route. */
export function RoadBreakdownChart({ route }: { route: Route }) {
  const [data, setData] = useState<RoadBreakdown | undefined>();
  useEffect(() => {
    setData(undefined);
    const controller = new AbortController();
    fetchRoadBreakdown(route, controller.signal)
      .then(setData)
      .catch(() => {});
    return () => controller.abort();
  }, [route]);
  useRouteSignals(route, data?.signals);
  if (!data) return null;
  const motorised = isMotorised(route.costing);
  return (
    <div className="breakdowns">
      {data.signals.length && route.costing !== "pedestrian" ? (
        <p className="fact route-signals">
          <Icon name="traffic-light" size={16} />
          <span>
            {data.signals.length === 1
              ? t("trafficLightOne")
              : t("trafficLights", { n: data.signals.length })}
          </span>
        </p>
      ) : null}
      <SegmentedBar
        title={t("roadTypes")}
        parts={data.roads}
        // on foot the "cycleway" class is mostly footways
        labels={route.costing === "pedestrian" ? { ...LABELS, cycleway: "roadFootway" } : LABELS}
      />
      {!motorised ? <SegmentedBar title={t("surface")} parts={data.surface} /> : null}
    </div>
  );
}

const SIGNALS_SOURCE = "owm-route-signals";

/** The traffic lights of the selected route as small dots on the map (from zoom 13). */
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
      const source = map.getSource(SIGNALS_SOURCE) as GeoJSONSource | undefined;
      if (source) return source.setData(data);
      map.addSource(SIGNALS_SOURCE, { type: "geojson", data });
      map.addLayer({
        id: SIGNALS_SOURCE,
        type: "circle",
        source: SIGNALS_SOURCE,
        minzoom: 13,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 3, 17, 6],
          "circle-color": "#dc2626",
          "circle-stroke-color": "#fde047",
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 13, 1, 17, 2],
        },
      });
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      if (map.getLayer(SIGNALS_SOURCE)) map.removeLayer(SIGNALS_SOURCE);
      if (map.getSource(SIGNALS_SOURCE)) map.removeSource(SIGNALS_SOURCE);
    };
  }, [map, route, signals]);
}
