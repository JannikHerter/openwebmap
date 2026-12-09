import type { ForecastResponse, TrafficSummaryResponse, WeatherWarning } from "@openwebmap/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useState } from "react";
import { formatTime } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { inCountries } from "../lib/region.ts";
import { useViewingLive } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { reverseArea } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { fetchSummary } from "../traffic/api.ts";
import { SKY, stationName, temp } from "../weather/Forecast.tsx";
import { fetchWarnings, WarningText, warningLabel } from "../weather/WeatherWarnings.tsx";
import {
  AREA_MIN_ZOOM,
  type AreaAddress,
  areaName,
  count,
  forecastPoint,
  nameLevel,
  namePoint,
  reportCounts,
  summaryBBox,
  trafficLevel,
  warningsPoint,
} from "./area.ts";
import { Icon } from "./Icon.tsx";

export interface View {
  center: LngLat;
  zoom: number;
  bounds: [number, number, number, number];
}

/** Wait this long after the map stops before asking: a pan with pauses asks once. */
const SETTLE_MS = 700;
/** Traffic counts change by the minute (the service polls every 1–5 min). */
const TRAFFIC_REFRESH_MS = 120_000;
/**
 * A start screen left open: a new forecast hour. As long as the forecast's browser cache
 * (max-age 900): a shorter interval would get the same answer.
 */
const FORECAST_REFRESH_MS = 900_000;
/** Warnings issued or ended meanwhile: the places service polls DWD every 5 minutes. */
const WARNINGS_REFRESH_MS = 300_000;

/** Counts up every `ms` while the page is visible, and when it is shown again. */
function useRefresh(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const next = () => !document.hidden && setTick((n) => n + 1);
    const timer = setInterval(next, ms);
    document.addEventListener("visibilitychange", next);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", next);
    };
  }, [ms]);
  return tick;
}

const readView = (map: MapLibreMap): View => {
  const c = map.getCenter();
  const b = map.getBounds();
  return {
    center: [c.lng, c.lat],
    zoom: map.getZoom(),
    bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
  };
};

/**
 * The map's view once it has settled; undefined while there is no map or while not `enabled`.
 * Turned off, it forgets the view (watching a live share: the sharer's area) and reads the map
 * afresh when turned on again, so a view from while it was off is never handed on.
 */
export function useSettledView(map: MapLibreMap | null, enabled = true): View | undefined {
  const [view, setView] = useState<View>();
  useEffect(() => {
    if (!map || !enabled) {
      setView(undefined);
      return;
    }
    // mounted during a flight (back to the start screen while the map flies): its moveend
    // brings the view, not a point halfway
    if (!map.isMoving()) setView(readView(map));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onMove = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setView(readView(map)), SETTLE_MS);
    };
    // a move that has just started: don't ask for the view being left
    const onStart = () => clearTimeout(timer);
    map.on("moveend", onMove);
    map.on("movestart", onStart);
    return () => {
      clearTimeout(timer);
      map.off("moveend", onMove);
      map.off("movestart", onStart);
    };
  }, [map, enabled]);
  // the render that turns it on comes before the effect above: not the old view meanwhile
  return enabled ? view : undefined;
}

/** Names by grid cell (see `namePoint`): coming back to a town asks nothing. */
const names = new Map<string, AreaAddress | null>();
const MAX_NAMES = 300;

function useAreaName(view: View | undefined): string | undefined {
  const at = view ? namePoint(view.center, view.zoom) : undefined;
  const level = view ? nameLevel(view.zoom) : "city";
  // from the cache on the first render: back on the start screen, the card is there at once
  const [address, setAddress] = useState<AreaAddress | null | undefined>(() =>
    at ? names.get(at.key) : undefined,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at.key` captures the point
  useEffect(() => {
    if (!at) return;
    const known = names.get(at.key);
    if (known !== undefined) return setAddress(known);
    const controller = new AbortController();
    reverseArea(at.point, controller.signal)
      .then((a) => {
        names.set(at.key, a ?? null);
        if (names.size > MAX_NAMES) names.delete(names.keys().next().value as string);
        setAddress(a ?? null);
      })
      // failed or timed out: no name rather than the last town's (the card hides); the next
      // move asks again
      .catch((err: Error) => err.name !== "AbortError" && setAddress(null));
    return () => controller.abort();
  }, [at?.key]);
  return address ? areaName(address, level) : undefined;
}

/** The forecast for the view (from the next full hour); the same request for the whole grid cell. */
function useForecast(view: View | undefined): ForecastResponse | undefined {
  const point = view ? forecastPoint(view.center) : undefined;
  const key = point?.join(",");
  const [forecast, setForecast] = useState<ForecastResponse>();
  const tick = useRefresh(FORECAST_REFRESH_MS);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the point
  useEffect(() => {
    if (!point) return;
    const controller = new AbortController();
    fetch(`/api/places/v1/forecast?lat=${point[1]}&lon=${point[0]}`, {
      signal: withTimeout(controller.signal),
    })
      .then((r) => (r.ok ? (r.json() as Promise<ForecastResponse>) : undefined))
      .then(setForecast)
      .catch((err: Error) => err.name !== "AbortError" && setForecast(undefined));
    return () => controller.abort();
  }, [key, tick]);
  return forecast;
}

const SEVERITY_RANK: Record<WeatherWarning["severity"], number> = {
  extreme: 0,
  severe: 1,
  moderate: 2,
};

function useWarnings(view: View | undefined): WeatherWarning[] {
  const point = view ? warningsPoint(view.center) : undefined;
  const key = point?.join(",");
  // the town the warnings were fetched for: a move to the next town doesn't keep the last
  // one's ice warning under the new name while its own are loading
  const area = view ? namePoint(view.center, view.zoom).key : undefined;
  const [fetched, setFetched] = useState<{ area: string; warnings: WeatherWarning[] }>();
  const tick = useRefresh(WARNINGS_REFRESH_MS);
  // `area` too: zooming from town to district names another area at the same point
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the point
  useEffect(() => {
    if (!point || !area) return;
    const controller = new AbortController();
    fetchWarnings([point], controller.signal)
      .then((w) =>
        setFetched({
          area,
          warnings: [...w].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]),
        }),
      )
      .catch((err: Error) => err.name !== "AbortError" && setFetched(undefined));
    return () => controller.abort();
  }, [key, area, tick]);
  if (!fetched || fetched.area !== area) return [];
  // one that ended since it was fetched isn't shown until the next refresh
  return fetched.warnings.filter((w) => !w.expires || Date.parse(w.expires) > Date.now());
}

/** The traffic counts in view, refreshed every two minutes while the page is visible. */
export function useTrafficSummary(view: View | undefined): TrafficSummaryResponse | undefined {
  const bbox = view ? summaryBBox(view.bounds, view.zoom, view.center) : undefined;
  const key = bbox?.join(",");
  const [summary, setSummary] = useState<TrafficSummaryResponse>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the bbox
  useEffect(() => {
    if (!bbox) return;
    let controller: AbortController | undefined;
    const load = () => {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      fetchSummary(bbox, controller.signal)
        .then(setSummary)
        // a service without /v1/summary (older version) or down: no traffic row
        .catch((err: Error) => err.name !== "AbortError" && setSummary(undefined));
    };
    load();
    const timer = setInterval(load, TRAFFIC_REFRESH_MS);
    // a tab opened in the background, or back after a while: now, not at the next tick
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      controller?.abort();
    };
  }, [key]);
  return summary;
}

const LEVEL_TEXT = {
  light: "areaTrafficLight",
  moderate: "areaTrafficModerate",
  heavy: "areaTrafficHeavy",
} as const;

function TrafficRow({ summary }: { summary: TrafficSummaryResponse }) {
  const dispatch = useDispatch();
  const level = trafficLevel(summary.flow);
  const reports = reportCounts(summary);
  // measured speeds say how busy it is; without them only what was reported, and that it is
  // only reports (Germany, Belgium, Luxembourg have no open speed data)
  // the facts in the headline (phones show only that line), the basis in the detail
  const headline = level
    ? [t(LEVEL_TEXT[level]), reports].filter(Boolean).join(" · ")
    : reports || t("areaNoReports");
  const detail = t(level ? "areaMeasured" : summary.flow.segments ? "areaFewFlow" : "areaNoFlow");
  return (
    <button
      type="button"
      className="list-item area-traffic"
      onClick={() => {
        dispatch({ type: "setTrafficVisible", visible: true });
        dispatch({ type: "showTraffic" });
      }}
    >
      <span className={`area-traffic-icon ${level ?? "unmeasured"}`}>
        <Icon name="traffic" size={18} />
      </span>
      <span>
        <span className="result-name">{headline}</span>
        <span className="result-address">{detail}</span>
      </span>
      <Icon name="chevron-right" size={18} />
    </button>
  );
}

function WarningRow({ warnings }: { warnings: WeatherWarning[] }) {
  const [first] = warnings;
  if (!first) return null;
  return (
    <details className={`area-warning ${first.severity}`}>
      <summary>
        <Icon name="warning" size={16} />
        <strong>{warningLabel(first)}</strong>
        {warnings.length > 1 ? (
          <span className="muted">
            {" "}
            {count(warnings.length - 1, "areaMoreWarning", "areaMoreWarnings")}
          </span>
        ) : null}
      </summary>
      <WarningText warning={first} />
      {warnings.slice(1).map((w) => (
        <p key={w.id}>
          <strong>{warningLabel(w)}</strong>
        </p>
      ))}
      <p className="muted small">{t(first.source === "knmi" ? "wxSourceKnmi" : "wxSource")}</p>
    </details>
  );
}

/**
 * The start screen's card for the area in view: its name, the weather now with official
 * warnings, and how the traffic is. It asks only once the map has settled, and on grids
 * (area.ts), so panning around a town reuses the answers. Hidden when zoomed out to a
 * country and outside the region (no data there).
 */
export function AreaCard() {
  const map = useMap();
  // watching someone's live location: no request may name the area in view (ADR 0009), also
  // not the sharer's area just after closing it
  const watchingLive = useViewingLive();
  const settled = useSettledView(map, !watchingLive);
  const view =
    settled && settled.zoom >= AREA_MIN_ZOOM && inCountries(settled.center) ? settled : undefined;
  const name = useAreaName(view);
  const forecast = useForecast(view);
  const now = forecast?.hours[0];
  const warnings = useWarnings(view);
  const summary = useTrafficSummary(view);
  const [credit, setCredit] = useState(false);
  if (!view || !name) return null;
  return (
    <section className="area-card" aria-label={t("areaCard")}>
      <div className="area-head">
        <h2 className="area-name">{name}</h2>
        {forecast && now ? (
          // a tap shows the station and DWD's attribution, as under every forecast (CC BY 4.0)
          <button
            type="button"
            className="area-weather"
            aria-expanded={credit}
            onClick={() => setCredit(!credit)}
          >
            {temp(now.tempC)}
            <Icon name={`sky-${now.sky}`} size={20} />
            <span className="visually-hidden">
              {t(SKY[now.sky])}, {t("areaForecastAt", { time: formatTime(new Date(now.time)) })}
            </span>
          </button>
        ) : null}
      </div>
      {credit && forecast ? (
        <p className="area-credit muted small">
          {/* the next full hour's forecast (MOSMIX is hourly): at 10:01, the one for 11:00 */}
          {formatTime(new Date(now?.time ?? forecast.issued))} ·{" "}
          {t("forecastSource", {
            station: stationName(forecast.station.name),
            distance: forecast.station.distanceKm,
          })}
        </p>
      ) : null}
      <WarningRow warnings={warnings} />
      {summary ? <TrafficRow summary={summary} /> : null}
    </section>
  );
}
