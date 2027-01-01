import type { SourceId, SourceStatus, SourcesResponse } from "@openwebmap/shared";
import { useEffect, useRef, useState } from "react";
import { formatAgo, formatCount } from "../lib/format.ts";
import { type MessageKey, t, tn } from "../lib/i18n.ts";
import { useViewingLive } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { countryName } from "../search/photon.ts";
import { useSettledView, useTrafficSummary } from "../ui/AreaCard.tsx";
import { AREA_MIN_ZOOM } from "../ui/area.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { mapPadding } from "../ui/layout.ts";
import { fetchSources } from "./api.ts";
import { eventTitle } from "./labels.ts";
import { useTraffic } from "./shown.ts";
import { FLOW_COLORS } from "./TrafficLayer.tsx";

/** Source names in the UI language (the service names them in the publisher's). */
const NAMES: Partial<Record<SourceId, MessageKey>> = {
  autobahn: "srcAutobahn",
  "ndw-speed": "srcNdwSpeed",
  "ndw-traveltime": "srcNdwTravelTime",
  "ndw-closures": "srcNdwClosures",
  "ndw-bridges": "srcNdwBridges",
  cita: "srcCita",
  gipod: "srcGipod",
};
const sourceName = (s: SourceStatus) => {
  const key = NAMES[s.id];
  return key ? t(key) : s.name;
};
/** Licence names stay as published (CC0 1.0, Modellicentie …); descriptions are translated. */
const sourceLicense = (s: SourceStatus) =>
  s.id === "autobahn" ? t("licAutobahn") : s.id.startsWith("ndw-") ? t("licNdw") : s.license;

/** Shows where traffic data comes from and how fresh it is ("transparent traffic"). */
export function TrafficPanel() {
  const traffic = useTraffic();
  const [data, setData] = useState<SourcesResponse | undefined>();
  const [error, setError] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // opened from the area card's traffic row, which is gone now: continue here, not at the top
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchSources()
        .then((d) => {
          if (!cancelled) {
            setData(d);
            setError(false);
          }
        })
        .catch(() => !cancelled && setError(true));
    void load();
    const timer = setInterval(() => !document.hidden && load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return (
    <section className="traffic-panel">
      <h2 ref={heading} tabIndex={-1}>
        {t("traffic")}
      </h2>
      <label className="check-row toggle">
        <input
          type="checkbox"
          checked={traffic.on}
          onChange={(e) => traffic.show(e.target.checked)}
        />
        {t("trafficLayer")}
      </label>
      <div className="legend-row">
        <span>{t("legendFree")}</span>
        <div className="legend" aria-hidden>
          {(["free", "moderate", "slow", "jam", "closed"] as const).map((level) => (
            <span key={level} style={{ background: FLOW_COLORS[level] }} />
          ))}
        </div>
        <span>{t("legendClosed")}</span>
      </div>

      <AreaReports />

      <h3>{t("trafficSources")}</h3>
      <p className="muted">{t("trafficSourcesIntro")}</p>
      {error ? <p className="status error">{t("trafficUnavailable")}</p> : null}
      {data?.liveTraffic.enabled ? (
        <p className="muted">
          {t("liveRouting", {
            n: formatCount(data.liveTraffic.edgesWithTraffic),
            closed: formatCount(data.liveTraffic.closedEdges),
          })}
        </p>
      ) : null}
      <ul className="sources">
        {data?.sources.map((s) => (
          <li key={s.id}>
            <div className="source-head">
              <strong>{sourceName(s)}</strong>
              <span className="badge">{s.country}</span>
            </div>
            <div className="muted">
              {s.lastSuccessAt
                ? t("lastUpdate", { ago: formatAgo(s.lastSuccessAt) })
                : t("notUpdated")}
              {" · "}
              {t("items", { n: formatCount(s.itemCount) })}
              {s.matchedCount ? ` · ${t("matched", { n: formatCount(s.matchedCount) })}` : ""}
            </div>
            {s.lastError ? (
              <details className="status error">
                <summary>{t("sourceUpdateFailed")}</summary>
                <div className="muted small">{t("sourceError", { error: s.lastError })}</div>
              </details>
            ) : null}
            <div className="muted small">
              <a href={s.homepage} target="_blank" rel="noopener noreferrer">
                {s.publisher}
              </a>{" "}
              · <LicensedText text={sourceLicense(s)} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The jams, accidents and closures in view (what the start screen's area card counts), most
 * delay first; a tap shows the report on the map.
 */
function AreaReports() {
  const map = useMap();
  const { show: showTraffic } = useTraffic();
  // watching someone's live location: no request may name the area in view (ADR 0009), also
  // not the sharer's area just after closing it
  const watchingLive = useViewingLive();
  const settled = useSettledView(map, !watchingLive);
  // flying to a report keeps the list of the view it was picked from: the others stay a tap away
  const flying = useRef(false);
  const [listed, setListed] = useState(settled);
  useEffect(() => {
    if (flying.current) flying.current = false;
    else setListed(settled);
  }, [settled]);
  const view = listed && !watchingLive && listed.zoom >= AREA_MIN_ZOOM ? listed : undefined;
  const summary = useTrafficSummary(view);
  if (!listed || watchingLive) return null;
  return (
    <section className="area-reports">
      <h3>{t("areaReports")}</h3>
      {!view ? (
        <p className="muted">{t("areaReportsZoom")}</p>
      ) : !summary ? null : (
        <>
          {summary.top.length ? (
            <ul>
              {summary.top.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    className="list-item"
                    onClick={() => {
                      if (!map) return;
                      // the layer turned off meanwhile: there would be nothing to see there
                      showTraffic(true);
                      flying.current = true;
                      map.flyTo({
                        center: e.point,
                        zoom: Math.max(14, map.getZoom()),
                        padding: mapPadding(),
                      });
                    }}
                  >
                    <Icon
                      name={
                        e.kind === "accident"
                          ? "warning"
                          : e.blocking || e.kind === "closure"
                            ? "close"
                            : "traffic"
                      }
                    />
                    <span>
                      <span className="result-name">{eventTitle(e)}</span>
                      {e.direction || e.delayMinutes ? (
                        <span className="result-address">
                          {[e.direction, e.delayMinutes ? t("delay", { min: e.delayMinutes }) : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : summary.reportsUnavailableFor ? (
            <p className="muted">
              {t("areaReportsUnavailableFor", {
                country:
                  countryName(summary.reportsUnavailableFor) ??
                  summary.reportsUnavailableFor.toUpperCase(),
              })}
            </p>
          ) : (
            <p className="muted">{t("areaReportsNone")}</p>
          )}
          {/* the server lists the 10 most important: rush hour has more jams than that (the
              rest are on the map; zooming in may not bring them here, they can be anywhere) */}
          {summary.jams + summary.accidents + summary.closures > summary.top.length ? (
            <p className="muted small">
              {t("areaReportsShown", {
                shown: formatCount(summary.top.length),
                total: formatCount(summary.jams + summary.accidents + summary.closures),
              })}
            </p>
          ) : null}
          {summary.roadworks ? (
            <p className="muted small">
              {tn("areaRoadwork", summary.roadworks, { n: formatCount(summary.roadworks) })}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
