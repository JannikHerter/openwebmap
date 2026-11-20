import { useEffect, useState } from "react";
import { formatDistance } from "../lib/format.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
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
function SegmentedBar({ title, parts }: { title: string; parts: Breakdown }) {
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
              title={`${t(LABELS[p.key] ?? "surfaceUnknown")}: ${Math.round((p.meters / total) * 100)} %`}
            />
          ) : null,
        )}
      </div>
      <ul className="breakdown-legend">
        {shown.map((p) => (
          <li key={p.key}>
            <span className={`swatch series-${slot(p.key, parts.indexOf(p))}`} aria-hidden="true" />
            {t(LABELS[p.key] ?? "surfaceUnknown")}{" "}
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
  if (!data) return null;
  const motorised = isMotorised(route.costing);
  return (
    <div className="breakdowns">
      <SegmentedBar title={t("roadTypes")} parts={data.roads} />
      {!motorised ? <SegmentedBar title={t("surface")} parts={data.surface} /> : null}
    </div>
  );
}
