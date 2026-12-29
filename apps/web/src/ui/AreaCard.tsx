import type {
  ForecastResponse,
  TrafficSummaryResponse,
  WarningsResponse,
  WeatherWarning,
} from "@openwebmap/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { Fragment, useEffect, useState } from "react";
import { formatDateTimeAt, formatTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t, tn } from "../lib/i18n.ts";
import { inCountries } from "../lib/region.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useViewingLive } from "../live/LiveShare.tsx";
import { useMap } from "../map/MapView.tsx";
import { reverseArea } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { fetchSummary } from "../traffic/api.ts";
import { useTraffic } from "../traffic/shown.ts";
import { FORECAST_SOURCES, ForecastSource, SKY, temp } from "../weather/Forecast.tsx";
import {
  fetchWarnings,
  showOriginal,
  WarningCredits,
  WarningIssuer,
  WarningNotes,
  WarningText,
  warningLabel,
  warningNote,
  warningTime,
} from "../weather/WeatherWarnings.tsx";
import {
  AREA_MIN_ZOOM,
  type AreaAddress,
  areaName,
  flowAt,
  forecastPoint,
  nameLevel,
  namePoint,
  nearby,
  reportCounts,
  summaryBBox,
  summaryCenter,
  summaryCovers,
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
/**
 * Warnings issued or ended meanwhile: the places service polls DWD every 5 minutes, MeteoAlarm
 * every 4, whose warnings may reach the user ten minutes late at most (its terms).
 */
const WARNINGS_REFRESH_MS = 240_000;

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
  // already on the first render: back on the start screen, the card is there at once (with a
  // name from the cache), not a frame later pushing the content down
  const [view, setView] = useState<View | undefined>(() =>
    map && enabled && !map.isMoving() ? readView(map) : undefined,
  );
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

/** The name shown, the grid cell (`namePoint` key) it is for and its country. */
interface ShownName {
  key: string;
  name: string;
  countrycode?: string;
}

function useAreaName(view: View | undefined): ShownName | undefined {
  const at = view ? namePoint(view.center, view.zoom) : undefined;
  const level = view ? nameLevel(view.zoom) : "city";
  // the last name looked up and where: it stands in while a view nearby loads its own
  const [last, setLast] = useState<{ key: string; point: LngLat; address: AreaAddress | null }>();
  // after a failed lookup (the card hides) ask again now and then, not only after a move to
  // another cell; a known name is answered from the cache
  const tick = useRefresh(WARNINGS_REFRESH_MS);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at.key` captures the point
  useEffect(() => {
    if (!at) return;
    const known = names.get(at.key);
    if (known !== undefined) return setLast({ ...at, address: known });
    const controller = new AbortController();
    reverseArea(at.point, controller.signal)
      .then((a) => {
        names.set(at.key, a ?? null);
        if (names.size > MAX_NAMES) names.delete(names.keys().next().value as string);
        setLast({ ...at, address: a ?? null });
      })
      // failed or timed out: no name rather than the last town's (the card hides); a move to
      // another cell, the next refresh or coming back to the tab asks again
      .catch((err: Error) => err.name !== "AbortError" && setLast(undefined));
    return () => controller.abort();
  }, [at?.key, tick]);
  // a known name from the cache while rendering: back on the start screen or in a town seen
  // before, the card is there at once, without a frame of the last town's name (or of none)
  const known = at ? names.get(at.key) : undefined;
  const own = at && known !== undefined ? { key: at.key, address: known } : undefined;
  // while a name loads, the last one only close by (`nearby`): far off the card hides until it
  // is there, as on the first view, so that the new view's weather and traffic never stand
  // under the last town's name
  const shown =
    own ?? (view && at && last && nearby(last.point, at.point, view.zoom) ? last : undefined);
  const name = shown?.address ? areaName(shown.address, level) : undefined;
  return shown && name
    ? { key: shown.key, name, countrycode: shown.address?.countrycode }
    : undefined;
}

/**
 * The forecast for the view (from the next full hour); the same request for the whole grid
 * cell. While a new view's forecast loads, the last one only close by (`nearby`): Hamburg's
 * weather never stands under Schwerin's name.
 */
function useForecast(view: View | undefined): ForecastResponse | undefined {
  const point = view ? forecastPoint(view.center, view.zoom) : undefined;
  const key = point?.join(",");
  const [fetched, setFetched] = useState<{ point: LngLat; forecast: ForecastResponse }>();
  const tick = useRefresh(FORECAST_REFRESH_MS);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the point
  useEffect(() => {
    if (!point) return;
    const controller = new AbortController();
    fetch(`/api/places/v1/forecast?lat=${point[1]}&lon=${point[0]}${FORECAST_SOURCES}`, {
      signal: withTimeout(controller.signal),
    })
      .then((r) => (r.ok ? (r.json() as Promise<ForecastResponse>) : undefined))
      .then((forecast) => setFetched(forecast && { point, forecast }))
      .catch((err: Error) => err.name !== "AbortError" && setFetched(undefined));
    return () => controller.abort();
  }, [key, tick]);
  return view && point && fetched && nearby(fetched.point, point, view.zoom)
    ? fetched.forecast
    : undefined;
}

const SEVERITY_RANK: Record<WeatherWarning["severity"], number> = {
  extreme: 0,
  severe: 1,
  moderate: 2,
};

/**
 * The warnings at the centre of the view, for the name shown (`shownKey`): they are kept with
 * the name's grid cell they were fetched for and shown only under that name, so the last
 * town's ice warning never stands under the next town's name, nor the next town's under the
 * last one's while its name loads. None while the card names a state: a warning is for a
 * district, not for all of Lower Saxony.
 */
function useWarnings(
  view: View | undefined,
  shownKey: string | undefined,
): WarningsResponse | undefined {
  const local = view && nameLevel(view.zoom) !== "state";
  const point = view && local ? warningsPoint(view.center) : undefined;
  const key = point?.join(",");
  const area = view && local ? namePoint(view.center, view.zoom).key : undefined;
  const [fetched, setFetched] = useState<{ area: string; key: string; answer: WarningsResponse }>();
  const tick = useRefresh(WARNINGS_REFRESH_MS);
  // `area` too: zooming from town to district names another area at the same point
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the point
  useEffect(() => {
    if (!point || !area || !key) return;
    const controller = new AbortController();
    const show = (answer: WarningsResponse) => {
      if (!controller.signal.aborted) setFetched({ area, key, answer });
    };
    fetchWarnings([point], controller.signal)
      .then(show)
      .catch(() => show({ warnings: [] }));
    return () => controller.abort();
  }, [key, area, tick]);
  if (!fetched || fetched.area !== area || fetched.area !== shownKey) return;
  const warnings = fetched.answer.warnings
    .filter((w) => !w.expires || Date.parse(w.expires) > Date.now())
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  // Within the same town keep a warning open, but never carry "none here" to another point.
  if (!warnings.length && fetched.key !== key) return;
  return { ...fetched.answer, warnings };
}

/**
 * The traffic counts in view, refreshed every two minutes while the page is visible. While a
 * new view's counts load, the last ones only as long as they speak for it (`summaryCovers`):
 * Hamburg's jams never stand under Schwerin's name, nor its reports in the traffic view's list.
 */
export function useTrafficSummary(view: View | undefined): TrafficSummaryResponse | undefined {
  const bbox = view ? summaryBBox(view.bounds, view.zoom, view.center) : undefined;
  const center = view ? summaryCenter(view.center, view.zoom) : undefined;
  const key = bbox && center ? [...bbox, ...center].join(",") : undefined;
  const [counted, setCounted] = useState<{
    bbox: [number, number, number, number];
    zoom: number;
    summary: TrafficSummaryResponse;
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the bbox and centre
  useEffect(() => {
    if (!bbox || !center || !view) return;
    const { zoom } = view;
    let controller: AbortController | undefined;
    const load = () => {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      fetchSummary(bbox, center, controller.signal)
        .then((summary) => setCounted({ bbox, zoom, summary }))
        // a service without /v1/summary (older version) or down: no traffic row
        .catch((err: Error) => err.name !== "AbortError" && setCounted(undefined));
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
  return view && bbox && counted && summaryCovers(counted, bbox, view.center, view.zoom)
    ? counted.summary
    : undefined;
}

const LEVEL_TEXT = {
  light: "areaTrafficLight",
  moderate: "areaTrafficModerate",
  heavy: "areaTrafficHeavy",
} as const;

function TrafficRow({
  summary,
  countrycode,
}: {
  summary: TrafficSummaryResponse;
  countrycode?: string;
}) {
  const dispatch = useDispatch();
  const { show: showOnMap } = useTraffic();
  const flow = flowAt(summary, countrycode);
  const level = trafficLevel(flow);
  const reports = reportCounts(summary);
  // measured speeds say how busy it is; without them only what was reported, and that it is
  // only reports (most of Germany and Wallonia have no open speed data)
  // the facts in the headline (phones show only that line), the basis in the detail
  const headline = level
    ? [t(LEVEL_TEXT[level]), reports].filter(Boolean).join(" · ")
    : reports || t("areaNoReports");
  const detail = t(level ? "areaMeasured" : flow.segments ? "areaFewFlow" : "areaNoFlow");
  return (
    <button
      type="button"
      className="list-item area-traffic"
      onClick={() => {
        showOnMap(true);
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

function WarningRow({ answer, timeZone }: { answer: WarningsResponse; timeZone: string }) {
  const { warnings } = answer;
  const note = warningNote(answer);
  const [first] = warnings;
  if (!first) return null;
  return (
    <details className={`area-warning ${first.severity}`}>
      <summary>
        <Icon name="warning" size={16} />
        <strong>{warningLabel(first)}</strong>
        {/* issued ahead of its start: "from 14:00", or it reads as if in force now */}
        {first.onset && Date.parse(first.onset) > Date.now() ? (
          <span className="muted">
            {" "}
            · {t("wxFrom", { time: formatDateTimeAt(first.onset, timeZone) })}
          </span>
        ) : null}
        <WarningIssuer warning={first} timeZone={timeZone} />
        {warnings.length > 1 ? (
          <span className="muted"> {tn("areaMoreWarning", warnings.length - 1)}</span>
        ) : null}
      </summary>
      {warningTime(first, timeZone) ? (
        <p className="muted small">{warningTime(first, timeZone)}</p>
      ) : null}
      <WarningText warning={first} />
      <WarningNotes warning={first} />
      {warnings.slice(1).map((w) => (
        <Fragment key={w.id}>
          <p>
            <strong>{warningLabel(w)}</strong>
            {warningTime(w, timeZone) ? (
              <span className="muted"> · {warningTime(w, timeZone)}</span>
            ) : null}
            <WarningIssuer warning={w} timeZone={timeZone} />
          </p>
          {/* (its terms: our translated type only together with the original) */}
          {showOriginal(w) ? <WarningText warning={w} /> : null}
          <WarningNotes warning={w} />
        </Fragment>
      ))}
      {/* each publisher once: at a border the row has warnings of two */}
      <WarningCredits warnings={warnings} />
      {note ? <p className="muted small">{note}</p> : null}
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
  const shown = useAreaName(view);
  const name = shown?.name;
  const forecast = useForecast(view);
  // the next full hour, re-chosen every minute: the same hour a fresh forecast would start
  // with (the service sends only hours ahead), and the credit says which one
  useRefresh(60_000);
  const now = forecast?.hours.find((h) => Date.parse(h.time) > Date.now());
  const answer = useWarnings(view, shown?.key);
  // Keep the map clear for long presses. Coverage goes in the warning details or, when
  // there is no warning to open, in the weather button's details.
  const note = answer && !answer.warnings.length ? warningNote(answer) : undefined;
  const gap = note && answer?.coverage?.[0] !== "covered";
  const summary = useTrafficSummary(view);
  const [credit, setCredit] = useState(false);
  const zoneAt = useZoneAt();
  if (!view || !name) return null;
  const timeZone = zoneAt(view.center);
  return (
    <section className="area-card" aria-label={t("areaCard")}>
      <div className="area-head">
        <h2 className="area-name">{name}</h2>
        {now || note ? (
          <button
            type="button"
            className="area-weather"
            title={note}
            aria-expanded={credit}
            onClick={() => setCredit(!credit)}
          >
            {now ? (
              <>
                {temp(now.tempC)}
                <Icon name={`sky-${now.sky}`} size={20} />
                <span className="visually-hidden">
                  {t(SKY[now.sky])},{" "}
                  {t("areaForecastAt", { time: formatTimeAt(Date.parse(now.time), timeZone) })}
                </span>
              </>
            ) : null}
            {gap || !now ? <Icon name="info" size={20} /> : null}
            {note ? <span className="visually-hidden"> {note}</span> : null}
          </button>
        ) : null}
      </div>
      {credit && forecast && now ? (
        <p className="area-credit muted small">
          {/* the next full hour's forecast (they are hourly): at 10:01, the one for 11:00 */}
          {formatTimeAt(Date.parse(now.time), timeZone)} · <ForecastSource forecast={forecast} />
        </p>
      ) : null}
      {credit && note ? <p className="area-credit muted small">{note}</p> : null}
      {answer ? <WarningRow answer={answer} timeZone={timeZone} /> : null}
      {summary ? <TrafficRow summary={summary} countrycode={shown?.countrycode} /> : null}
    </section>
  );
}
