import type { AirStationsResponse } from "@openwebmap/shared";
import { licenseParts, licenseUrl } from "@openwebmap/shared/licenses";
import type * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatTime, formatTimeAt } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { legalPage } from "../lib/legal.ts";
import { isDark } from "../lib/theme.ts";
import { loadZones, useZoneAt, zoneAt } from "../lib/zone.ts";
import { gl } from "../map/gl.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { keepPopupInView, popupMaxWidth } from "../map/popupFit.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { LayerLegend, LegendScale } from "../ui/LayerLegend.tsx";
import {
  AIR_COLORS,
  AIR_LEVELS,
  type AirPoint,
  airCredit,
  airState,
  isOldReading,
  newestReading,
  SENSOR_COLOR,
  stationsToGeoJson,
} from "./air.ts";

const SOURCE = "owm-air";
const AIR_LAYER = "owm-air-stations";
// The service admits sensors only in Armenia. Even before zone borders load, the
// popup (static DOM) and the legend must agree on the clock near a border.
const SENSOR_ZONE = "Asia/Yerevan";
/** The rain radar's layer (RadarLayer.tsx): drawn under the dots. */
const RADAR_LAYER = "owm-radar";
/** The stations are polled hourly by the places service; a quarter hour is fresh enough. */
const REFRESH_MS = 15 * 60_000;

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Only the dots tied for latest count. When their clocks disagree, name the device clock. */
function latestTime(visible: AirPoint[], lookup: typeof zoneAt): string | undefined {
  const newest = newestReading(visible);
  if (!newest) return;
  const at = Date.parse(newest);
  let zone: string | undefined;
  for (const s of visible) {
    if (s.measuredAt !== newest) continue;
    const here = "monitorId" in s ? SENSOR_ZONE : lookup([s.lon, s.lat]);
    if (zone && zone !== here && formatTime(at, zone) !== formatTime(at, here))
      return t("deviceTime", { time: formatTime(at) });
    zone = here;
  }
  return zone && formatTimeAt(at, zone);
}

/** Popup DOM, built with textContent only (station names come from the publishers). */
function stationPopup(s: AirPoint): HTMLElement {
  const root = el("div", "air-popup");
  const head = el("div", "air-popup-head");
  const sensor = "monitorId" in s;
  const dot = el("span", "air-dot");
  dot.setAttribute("aria-hidden", "true");
  head.append(dot);
  if (sensor) {
    dot.style.backgroundColor = SENSOR_COLOR;
    head.append(el("strong", undefined, t("airSensor")));
  } else {
    dot.classList.add(`air-${s.index}`);
    head.append(el("span", undefined, `${t("airQuality")}: `));
    head.append(el("strong", undefined, t(AIR_LEVELS[s.index] ?? "airModerate")));
  }
  root.append(head);
  root.append(el("div", undefined, s.name));
  const measured = el("div", "muted");
  const showTime = (zone: string) => {
    measured.textContent = t(sensor ? "airHourEnding" : "airMeasuredAt", {
      time: formatTimeAt(Date.parse(s.measuredAt), zone),
    });
  };
  if (sensor) showTime(SENSOR_ZONE);
  else {
    showTime(zoneAt([s.lon, s.lat]));
    // Unlike the React legend this DOM won't redraw when the exact borders arrive.
    const zones = loadZones([[s.lon, s.lat]]);
    if (zones instanceof Promise) void zones.then((lookup) => showTime(lookup([s.lon, s.lat])));
  }
  root.append(measured);
  if (s.components.length)
    root.append(
      el("div", "muted", s.components.map((c) => `${c.code} ${c.value} ${c.unit}`).join(" · ")),
    );
  if (s.provisional) root.append(el("div", "muted", t("airProvisional")));
  // the licence's name links to its text (LicensedText.tsx); the feed's texts stay text
  const credit = el("div", "source");
  if (sensor) {
    const link = el("a", undefined, s.source) as HTMLAnchorElement;
    link.href = `https://www.airgradient.com/map/locations/${s.monitorId}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    credit.append(link);
    if (s.contributor) credit.append(" · ", el("bdi", undefined, s.contributor));
    credit.append(" · ");
  }
  const attribution = sensor ? t("airSensorFiltered") : airCredit(s.source);
  for (const part of licenseParts(`${attribution} (${s.license})`)) {
    if (typeof part === "string") credit.append(part);
    else {
      const a = el("a", undefined, part.text) as HTMLAnchorElement;
      a.href = part.url;
      a.target = "_blank";
      a.rel = "license noopener noreferrer";
      credit.append(a);
    }
  }
  root.append(credit);
  return root;
}

/** A licence's name linked to its text, for the map's attribution (HTML), as RadarLayer's. */
const licenseLink = (name: string): string =>
  `<a href="${licenseUrl(name)}" target="_blank" rel="license noopener">${name}</a>`;

/** The light colours (very good, good) need an edge on a light map, very poor on a dark one. */
function strokeColor(): string {
  return isDark() ? "rgba(255, 255, 255, 0.75)" : "rgba(17, 24, 39, 0.55)";
}

function addLayer(map: maplibregl.Map) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    attribution: `${t("attrAir")} <a href="${legalPage("legal-notice")}#air" target="_blank" rel="noopener">${t("attrSources")}</a> · Umweltbundesamt (${licenseLink("dl-de/by-2-0")}), IRCEL-CELINE (${licenseLink("CC BY 4.0")}), ${t("airAttributionEea")} (${licenseLink("CC BY 4.0")})`,
  });
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  map.addLayer(
    {
      id: AIR_LAYER,
      type: "circle",
      source: SOURCE,
      metadata: { "owm:below-labels": true },
      paint: {
        "circle-color": ["get", "color"],
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 3.5, 9, 6, 14, 9],
        "circle-stroke-color": strokeColor(),
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 5, 0.75, 12, 1.5],
        // an old reading (over two hours) faded: still there, but not as sure as the rest
        "circle-opacity": ["case", ["get", "old"], 0.4, 1],
        "circle-stroke-opacity": ["case", ["get", "old"], 0.4, 1],
      },
    },
    before,
  );
  // over the rain radar, whichever was switched on first
  if (map.getLayer(RADAR_LAYER)) map.moveLayer(RADAR_LAYER, AIR_LAYER);
}

/**
 * Air quality layer: the index measured at each station, a dot
 * per station in the index colour. Only measurements: nothing is drawn between stations, so
 * the map doesn't show a model as if it were measured (docs/data-sources/weather.md).
 */
export function AirQualityLayer() {
  const map = useMap();
  const { view, measure } = useAppState();
  const [layers] = useMapLayers();
  const on = layers.air;
  const [stations, setStations] = useState<AirPoint[]>();
  const stateRef = useRef({ view, measure, stations });
  stateRef.current = { view, measure, stations };
  const [failed, setFailed] = useState(false);
  // when the stations were last asked for: what "old" is measured from (also after a failed
  // refresh, so readings kept from before a pause are faded as what they are)
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  const selected = useRef<{ popup: maplibregl.Popup; body: HTMLElement; station: AirPoint } | null>(
    null,
  );
  const controller = useRef<AbortController | undefined>(undefined);

  const load = useCallback(() => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    fetch("/api/places/v1/air/stations?eea=1&national=1&sensors=1", {
      signal: withTimeout(c.signal),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`air: HTTP ${r.status}`);
        return r.json() as Promise<AirStationsResponse>;
      })
      .then((body) => {
        setStations([
          ...(Array.isArray(body.stations) ? body.stations : []),
          ...(Array.isArray(body.sensors) ? body.sensors : []),
        ]);
        setFailed(false);
        setCheckedAt(Date.now());
      })
      .catch((err: unknown) => {
        if (c.signal.aborted || (err as Error).name === "AbortError") return;
        setStations((previous) => previous?.filter((s) => !("monitorId" in s)));
        setFailed(true);
        setCheckedAt(Date.now());
      });
  }, []);

  // load while on, and again every quarter hour while the tab is visible (also at once when it
  // is shown again after longer: the dots would be old, and not faded as old)
  useEffect(() => {
    if (!on) return;
    let loadedAt = Date.now();
    load();
    const refresh = () => {
      if (document.hidden || Date.now() - loadedAt < REFRESH_MS) return;
      loadedAt = Date.now();
      load();
    };
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      controller.current?.abort();
    };
  }, [on, load]);

  // the map layer (again after a style swap, e.g. light ↔ dark)
  useEffect(() => {
    if (!map || !on) return;
    const open = selected.current;
    if (open) {
      // Sensors still close on every check. A failed request retains indexed stations only.
      const next = stations?.find((s) => s.id === open.station.id);
      if (!next || "monitorId" in open.station) open.popup.remove();
      else if (next !== open.station) {
        // Keep Escape working from the licence link without stealing focus from e.g. search.
        const focused = open.body.contains(document.activeElement);
        open.body.replaceChildren(stationPopup(next));
        if (focused) open.body.querySelector("a")?.focus({ preventScroll: true });
        open.popup.setLngLat([next.lon, next.lat]);
        open.station = next;
      }
    }
    const data = stationsToGeoJson(stations ?? [], checkedAt);
    const add = () => {
      addLayer(map);
      // (a layer carried over into the other theme's style keeps its paint: the edge again)
      map.setPaintProperty(AIR_LAYER, "circle-stroke-color", strokeColor());
      (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data);
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, on, stations, checkedAt]);

  // a click on a dot: what was measured there
  useEffect(() => {
    if (!map || !on) return;
    const onClick = (e: MapLayerMouseEvent) => {
      // a click there measures, or nothing happens while navigating (MapInteractions, RoutePopups)
      if (stateRef.current.measure || stateRef.current.view === "navigating") return;
      const f = e.features?.[0];
      if (f?.geometry.type !== "Point") return;
      const station = stateRef.current.stations?.find((s) => s.id === f.properties.stationId);
      if (!station) return;
      // MapLibre still calls the previous popup's close listener on this click.
      selected.current?.popup.remove();
      const popup = new gl.Popup({ closeButton: true, maxWidth: popupMaxWidth(280) });
      const body = el("div");
      body.append(stationPopup(station));
      selected.current = { popup, body, station };
      popup.on("close", () => {
        selected.current = null;
      });
      keepPopupInView(popup, map);
      popup.setLngLat([station.lon, station.lat]).setDOMContent(body).addTo(map);
    };
    map.on("click", AIR_LAYER, onClick);
    return () => {
      selected.current?.popup.remove();
      map.off("click", AIR_LAYER, onClick);
    };
  }, [map, on]);

  // off: remove it
  useEffect(() => {
    if (!map || on) return;
    if (map.getLayer(AIR_LAYER)) map.removeLayer(AIR_LAYER);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  }, [map, on]);

  // (the camera hardly rests while navigating, and stations are kilometres apart)
  const settled = useSettledView(map, on && view !== "navigating");
  const lookup = useZoneAt();
  if (!on) return null;
  // Even while navigating (no settled view), explain only the points on this map.
  const bounds = map?.getBounds();
  const visible = stations?.filter(({ lon, lat }) => bounds?.contains([lon, lat])) ?? [];
  const state =
    failed && !visible.length
      ? "failed"
      : !stations
        ? "loading"
        : settled && airState(stations, settled, checkedAt);
  const sensors = visible.some((s) => "monitorId" in s);
  const indexed = !sensors || visible.some((s) => "index" in s);
  const latest = latestTime(visible, lookup);
  const someOld = visible.some((s) => isOldReading(s, checkedAt));
  return (
    <LayerLegend
      id="air"
      icon="air"
      title={t("airQuality")}
      state={state}
      onRetry={load}
      className={`air-legend${layers.radar ? " above-radar" : ""}`}
    >
      {indexed && (
        <LegendScale
          label={t("airLegend")}
          colors={AIR_COLORS}
          steps={AIR_LEVELS.map((key) => t(key))}
        />
      )}
      {sensors && (
        <p className="air-note air-old-note">
          <span className="air-swatch" style={{ backgroundColor: SENSOR_COLOR }} aria-hidden />
          {t("airSensor")}
        </p>
      )}
      <p className="air-note">
        <span className="air-coverage">
          {t("airHourlyNote")}
          {latest ? " · " : ""}
        </span>
        {latest ? t("airLatest", { time: latest }) : null}
      </p>
      {someOld && (
        <p className="air-note air-old-note">
          <span className="air-swatch air-2 air-old" aria-hidden />
          {t("airOld")}
        </p>
      )}
    </LayerLegend>
  );
}
