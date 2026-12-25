import type { WeatherMapField, WeatherMapResponse } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import type { GeoJSONSource, ImageSource, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatAgo, formatDateTimeAt } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { locale, type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { Icon } from "../ui/Icon.tsx";
import { LayerLegend, type LayerState } from "../ui/LayerLegend.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  arrow,
  type ForecastField,
  type ForecastValue,
  type HourValues,
  hourOf,
  readValues,
  valueAt,
  valuesIn,
} from "./forecastMap.ts";
import "./forecastLayer.css";

const API = "/api/places/v1/weather-map";
const PICTURE = "owm-forecast";
const NUMBERS = "owm-forecast-numbers";
const ARROW = "owm-forecast-arrow";
/** A run comes every six hours. The list also moves on with the clock. */
const REFRESH_MS = 10 * 60_000;
/** A run is at most ten hours old when all is well: they come every six and take three to four. */
const OLD_MS = 14 * 3600_000;
/** Shortest time an hour stays on screen while playing. */
const PLAY_STEP_MS = 1000;

const COMPASS: MessageKey[] = ["dirN", "dirNE", "dirE", "dirSE", "dirS", "dirSW", "dirW", "dirNW"];

const attribution = (): string =>
  `${t("wxModelSource")} Deutscher Wetterdienst (<a href="${licenseUrl("CC BY 4.0")}" target="_blank" rel="license noopener">CC BY 4.0</a>)`;

const [celsius, kmh, mph] = (["celsius", "kilometer-per-hour", "mile-per-hour"] as const).map(
  (unit) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "short",
      maximumFractionDigits: 0,
    }),
);
const plain = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });

/** The colours go under the roads, which stay as they are; the numbers under the names. */
function addLayers(map: MapLibreMap, hour: HourValues, url: string, dark: boolean) {
  const [w, s, e, n] = hour.bounds;
  const picture = map.getSource<ImageSource>(PICTURE);
  if (picture) {
    if (picture.url !== url) picture.updateImage({ url });
  } else {
    map.addSource(PICTURE, {
      type: "image",
      url,
      coordinates: [
        [w, n],
        [e, n],
        [e, s],
        [w, s],
      ],
    });
    const source = map.getSource(PICTURE) as (ImageSource & { attribution?: string }) | undefined;
    if (source) source.attribution = attribution();
  }
  const metadata = { "owm:below-labels": true };
  if (!map.getLayer(PICTURE))
    map.addLayer({
      id: PICTURE,
      type: "raster",
      source: PICTURE,
      metadata,
      paint: { "raster-fade-duration": 0 },
    });
  // (light colours on a dark map: with less of them its names stay the brightest)
  map.setPaintProperty(PICTURE, "raster-opacity", dark ? 0.5 : 0.7);
  // (also after a style swap, which puts it over the roads with the other overlays)
  const order = map.getLayersOrder();
  const roads = order.find((id) => /^(roads|tunnels|buildings|boundaries)/.test(id));
  if (roads && order.indexOf(PICTURE) > order.indexOf(roads)) map.moveLayer(PICTURE, roads);

  if (!map.hasImage(ARROW)) map.addImage(ARROW, arrow(), { pixelRatio: 2 });
  if (!map.getSource(NUMBERS))
    map.addSource(NUMBERS, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  if (!map.getLayer(NUMBERS))
    map.addLayer(
      {
        id: NUMBERS,
        type: "symbol",
        source: NUMBERS,
        metadata,
        layout: {
          "text-field": ["get", "text"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 13,
          "icon-image": ["case", ["has", "to"], ARROW, ""],
          "icon-rotate": ["coalesce", ["get", "to"], 0],
          "icon-rotation-alignment": "map",
          // (a number without its arrow would hide that something is missing)
          "text-offset": ["case", ["has", "to"], ["literal", [0, 1.4]], ["literal", [0, 0]]],
        },
        paint: {
          "text-color": "#111827",
          "text-halo-color": "rgba(255, 255, 255, 0.85)",
          "text-halo-width": 1.5,
        },
      },
      map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined,
    );
}

function removeLayers(map: MapLibreMap) {
  for (const id of [NUMBERS, PICTURE]) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
  }
}

/** The hours there are, asked for again now and then while the layer is on. */
function useHours(on: boolean) {
  const [answer, setAnswer] = useState<WeatherMapResponse>();
  const [failed, setFailed] = useState(false);
  const [asked, ask] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` asks again
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    let loadedAt = 0;
    const load = () => {
      loadedAt = Date.now();
      setFailed(false);
      fetch(API, { signal: withTimeout(controller.signal) })
        .then((r) => {
          if (!r.ok) throw new Error(`weather map: HTTP ${r.status}`);
          return r.json() as Promise<WeatherMapResponse>;
        })
        .then(setAnswer)
        .catch(() => !controller.signal.aborted && setFailed(true));
    };
    load();
    const refresh = () => {
      if (!document.hidden && Date.now() - loadedAt >= REFRESH_MS) load();
    };
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      controller.abort();
    };
  }, [on, asked]);
  return { answer, failed, reload: useCallback(() => ask((n) => n + 1), []) };
}

async function load(id: string, field: WeatherMapField, signal: AbortSignal) {
  const res = await fetch(`${API}/${id}/${field}`, { signal: withTimeout(signal, 45_000) });
  if (!res.ok) throw new Error(`weather map: HTTP ${res.status}`);
  return readValues(new Uint8Array(await res.arrayBuffer()));
}

/** An hour that is there: what it says, and what it is. */
interface Shown {
  id: string;
  time: string;
  hour: HourValues;
}

/**
 * Wind or temperature for the next five days, from DWD's model ICON-EU: colours under the roads,
 * the numbers over them, and one time for both
 * (docs/data-sources/weather.md#wind-and-temperature-on-the-map).
 */
export function ForecastLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const { view: page } = useAppState();
  const field: ForecastField = layers.temperature ? "temperature" : "wind";
  // (a turn needs the road and the room)
  const on = (layers.temperature || layers.wind) && page !== "navigating";
  const { answer, failed: listFailed, reload } = useHours(on);
  const [chosen, setChosen] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState<Shown>();
  const [failed, setFailed] = useState(false);
  const { units, kmPerUnit } = useDistances();
  const zoneAt = useZoneAt();
  const dark = useDark() && layers.base === "map";

  const hours = answer?.hours ?? [];
  const hour = hourOf(hours, chosen);
  const id = hour?.id;
  const time = hour?.time;
  const bounds = answer?.bounds;

  // the chosen hour's values; the last one stays on the map until they are there
  useEffect(() => {
    if (!on || !id || !time || !bounds) return;
    const controller = new AbortController();
    setFailed(false);
    Promise.all([
      load(id, field, controller.signal),
      field === "wind" ? load(id, "direction", controller.signal) : undefined,
    ])
      .then(([values, direction]) =>
        setShown({
          id,
          time,
          hour: { field, bounds, values, ...(direction ? { direction } : {}) },
        }),
      )
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setPlaying(false);
      });
    return () => controller.abort();
  }, [on, id, time, bounds, field]);

  // (never the wind's colours under the temperature's legend)
  const there = shown?.hour.field === field ? shown : undefined;
  const isCurrent = there?.id === id;

  const speed = useCallback(
    (ms: number) => (ms * 3.6) / kmPerUnit, // to km/h or mph
    [kmPerUnit],
  );

  useEffect(() => {
    if (!map) return;
    if (!on || !there) return removeLayers(map);
    const url = `${window.location.origin}${API}/${there.id}/${field}`;
    const write = () => {
      const b = map.getBounds();
      // a little around the view, for a map that is being moved
      const [dx, dy] = [(b.getEast() - b.getWest()) / 4, (b.getNorth() - b.getSouth()) / 4];
      const found = valuesIn(
        there.hour,
        [
          b.getWest() - dx,
          Math.max(-85, b.getSouth() - dy),
          b.getEast() + dx,
          Math.min(85, b.getNorth() + dy),
        ],
        map.getZoom(),
      );
      map.getSource<GeoJSONSource>(NUMBERS)?.setData({
        type: "FeatureCollection",
        features: found.map(({ at, value, from }) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: at },
          properties: {
            text: field === "temperature" ? `${plain.format(value)}°` : plain.format(speed(value)),
            ...(from === undefined ? {} : { to: (from + 180) % 360 }),
          },
        })),
      });
    };
    const draw = () => {
      addLayers(map, there.hour, url, dark);
      write();
    };
    draw();
    map.on("style.load", draw);
    map.on("moveend", write);
    return () => {
      map.off("style.load", draw);
      map.off("moveend", write);
    };
  }, [map, on, there, field, speed, dark]);

  // playing: the next hour once this one is drawn
  useEffect(() => {
    if (!on) setPlaying(false);
    if (!playing || !isCurrent || !hours.length) return;
    const timer = setTimeout(() => {
      const next = hours.findIndex((h) => h.id === id) + 1;
      setChosen(hours[next % hours.length]?.time);
    }, PLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [on, playing, isCurrent, hours, id]);

  const view = useSettledView(map, on);
  if (!on) return null;
  const title = t(field === "temperature" ? "layerTemperature" : "layerWind");
  const outside =
    bounds &&
    view &&
    (view.bounds[0] > bounds[2] ||
      view.bounds[2] < bounds[0] ||
      view.bounds[1] > bounds[3] ||
      view.bounds[3] < bounds[1]);
  const state: LayerState | undefined =
    failed || (listFailed && !there)
      ? "failed"
      : !answer || !there
        ? "loading"
        : outside
          ? "notHere"
          : Date.now() - Date.parse(answer.run) > OLD_MS
            ? { old: answer.run }
            : undefined;
  const windFormat = (units === "miles" ? mph : kmh) as Intl.NumberFormat;
  const say = ({ value, from }: ForecastValue) =>
    field === "temperature"
      ? (celsius as Intl.NumberFormat).format(value)
      : from === undefined
        ? windFormat.format(speed(value))
        : t("wxWindFrom", {
            speed: windFormat.format(speed(value)),
            direction: t(COMPASS[Math.round(from / 45) % 8] as MessageKey),
          });
  const middle = there && view ? valueAt(there.hour, view.center) : undefined;
  const label = hour && view ? formatDateTimeAt(hour.time, zoneAt(view.center)) : "";
  const index = hours.findIndex((h) => h.id === id);
  const colors = answer?.colors[field] ?? [];
  return (
    <LayerLegend
      id="forecast"
      icon={field === "temperature" ? "thermometer" : "wind"}
      title={title}
      state={state}
      onRetry={() => {
        setFailed(false);
        setShown(undefined);
        reload();
      }}
      className="forecast-legend"
      note={
        answer && hour ? (
          <>
            <div className="forecast-time">
              <button
                type="button"
                className="icon-button small"
                aria-label={t(playing ? "wxModelPause" : "wxModelPlay")}
                aria-pressed={playing}
                onClick={() => setPlaying((p) => !p)}
              >
                <Icon name={playing ? "pause" : "play"} size={16} />
              </button>
              <input
                type="range"
                min={0}
                max={hours.length - 1}
                value={index}
                aria-label={t("wxModelTime")}
                aria-valuetext={label}
                onChange={(e) => {
                  setPlaying(false);
                  setChosen(hours[Number(e.target.value)]?.time);
                }}
              />
              <strong className="forecast-when" aria-busy={!isCurrent}>
                {label}
              </strong>
            </div>
            <div className="forecast-scale" role="img" aria-label={title}>
              <span style={{ background: `linear-gradient(90deg, ${colors.map((c) => c[1])})` }} />
              {colors.map(([value], i) => (
                <span key={value}>
                  {field === "temperature"
                    ? `${plain.format(value)}°`
                    : (i === colors.length - 1 ? windFormat : plain).format(speed(value))}
                </span>
              ))}
            </div>
            {middle && isCurrent ? (
              <p className="air-note">{t("wxModelHere", { value: say(middle) })}</p>
            ) : null}
            <p className="air-note">
              {t("wxModelNote", { ago: formatAgo(answer.run) })}{" "}
              <LicensedText text={`${t("wxModelSource")} Deutscher Wetterdienst (CC BY 4.0)`} />
            </p>
          </>
        ) : undefined
      }
    />
  );
}
