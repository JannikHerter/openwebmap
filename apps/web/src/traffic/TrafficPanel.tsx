import type { SourcesResponse } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo, formatCount } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { fetchSources } from "./api.ts";
import { FLOW_COLORS } from "./TrafficLayer.tsx";

/** Shows where traffic data comes from and how fresh it is ("transparent traffic"). */
export function TrafficPanel() {
  const { trafficVisible } = useAppState();
  const dispatch = useDispatch();
  const [data, setData] = useState<SourcesResponse | undefined>();
  const [error, setError] = useState(false);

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
      <h2>{t("traffic")}</h2>
      <label className="toggle">
        <input
          type="checkbox"
          checked={trafficVisible}
          onChange={(e) => dispatch({ type: "setTrafficVisible", visible: e.target.checked })}
        />
        {t("trafficLayer")}
      </label>
      <div className="legend" aria-hidden>
        {(["free", "moderate", "slow", "jam", "closed"] as const).map((level) => (
          <span key={level} style={{ background: FLOW_COLORS[level] }} />
        ))}
      </div>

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
              <strong>{s.name}</strong>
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
              <div className="status error">{t("sourceError", { error: s.lastError })}</div>
            ) : null}
            <div className="muted small">
              <a href={s.homepage} target="_blank" rel="noopener noreferrer">
                {s.publisher}
              </a>{" "}
              · {s.license}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
