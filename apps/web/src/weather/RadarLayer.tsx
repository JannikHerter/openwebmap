import type { RadarFramesResponse } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import type { ImageSource, ErrorEvent as MapErrorEvent, Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatTime, formatTimeAt } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { useAppState } from "../state.tsx";
import { useSettledView } from "../ui/AreaCard.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  InLayerStack,
  LayerLegend,
  type LayerState,
  LegendScale,
  stateText,
} from "../ui/LayerLegend.tsx";
import { AGAIN_MS, asksAgain } from "./radar-again.ts";

const SOURCE = "owm-radar";
/** Europe's rain around DWD's image, a source and a layer of its own. */
const AROUND = "owm-radar-around";
const REFRESH_MS = 5 * 60_000;
/** DWD measures every five minutes: a newest frame older than this says so. */
const OLD_MS = 30 * 60_000;
/** Its rain colours, light to heavy. */
const COLORS = [
  "#b4f0fa",
  "#5ac8fa",
  "#2878d2",
  "#32b432",
  "#f0e628",
  "#f08c14",
  "#e61e1e",
  "#b414c8",
];
/** Shortest time a frame stays on screen while playing. */
const PLAY_STEP_MS = 1000;
/** A frame DWD hasn't rendered for us yet takes seconds; playing waits, but not forever. */
const MAX_FRAME_WAIT_MS = 8000;
/**
 * DWD's and GeoSphere Austria's open data are CC BY 4.0, which asks for a link to the licence
 * (`licenses.ts`), and so is MeteoSwiss's (opendatadocs.meteoswiss.ch terms of use). The two
 * are drawn into DWD's frames in Switzerland and Austria (apps/places/src/radar/), EUMETNET
 * OPERA's composite (CC BY 4.0 too) where none of the three measures, and around them.
 */
const attribution = (): string => {
  const cc = `<a href="${licenseUrl("CC BY 4.0")}" target="_blank" rel="license noopener">CC BY 4.0</a>`;
  const sa = `<a href="${licenseUrl("CC BY-SA 4.0")}" target="_blank" rel="license noopener">CC BY-SA 4.0</a>`;
  const dpc =
    '<a href="https://dpc-radar.readthedocs.io/it/latest/" target="_blank" rel="noopener">Radar-DPC</a>';
  return `${t("attrRadar")} Deutscher Wetterdienst (${cc}), MeteoSwiss (${cc}), GeoSphere Austria (${cc}), EUMETNET OPERA (${cc}) · OPERA + ${dpc} (${t("attrRadarAdapted")}, ${sa})`;
};

const radarUrl = (path: string) => `${window.location.origin}/api/places/v1/radar/${path}`;

/** An image of the radar: its source's and layer's id, address and area. */
interface Picture {
  id: string;
  url: string;
  bounds: [number, number, number, number];
}

/**
 * A frame's images (apps/places/src/radar.ts): DWD's area, and the rest of Europe around it,
 * coarser, when the server has it. `sources`: the products this client credits
 * (`attribution`), drawn in only then. Around every forecast frame it's the same grey: nobody
 * forecasts there. `forecast=1` (the server ignores it): a frame measured by now has another
 * address than its forecast, which the browser and the map still hold.
 */
function picturesOf(frames: RadarFramesResponse, frame: string): Picture[] {
  const forecast = frames.frames.find((f) => f.id === frame)?.forecast;
  const main = {
    id: SOURCE,
    url: radarUrl(
      `${frame}/image?${forecast ? "forecast=1&" : ""}sources=meteoswiss,geosphere,opera`,
    ),
    bounds: frames.bounds,
  };
  if (!frames.around) return [main];
  const around = {
    id: AROUND,
    url: radarUrl(`${forecast ? "forecast" : frame}/around?sources=opera${forecast ? "" : ",dpc"}`),
    bounds: frames.around.bounds,
  };
  return [around, main];
}

const sourceOf = (map: MapLibreMap, id: string) => map.getSource(id) as ImageSource | undefined;
/** Whether the radar's images on the map are there (or failed). */
const loaded = (map: MapLibreMap) =>
  [AROUND, SOURCE].every((id) => !map.getSource(id) || map.isSourceLoaded(id));
function remove(map: MapLibreMap, id: string) {
  if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(id)) map.removeSource(id);
}
/** Whether the map shows (or loads) these images. One asked for again keeps its address. */
const shows = (map: MapLibreMap, pictures: Picture[]) =>
  pictures.every((p) => sourceOf(map, p.id)?.url?.startsWith(p.url));

/** Why a view shows no radar, or an old one. */
function stateOf(
  frames: RadarFramesResponse | undefined,
  failed: boolean,
  view: ReturnType<typeof useSettledView>,
): LayerState | undefined {
  if (!frames) return failed ? "failed" : "loading";
  if (view) {
    if (view.zoom < frames.minZoom) return "zoom";
    const [w, s, e, n] = frames.around?.bounds ?? frames.bounds;
    const [west, south, east, north] = view.bounds;
    if (west > e || east < w || south > n || north < s) return "notHere";
  }
  const now = frames.frames.find((f) => f.id === frames.now)?.time;
  return now && Date.now() - Date.parse(now) > OLD_MS ? { old: now } : undefined;
}

/** Image corners: top left, top right, bottom right, bottom left. */
const cornersOf = ([w, s, e, n]: [number, number, number, number]) =>
  [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ] as [[number, number], [number, number], [number, number], [number, number]];

function useRadarFrames(on: boolean): [RadarFramesResponse | undefined, () => void, boolean] {
  const [frames, setFrames] = useState<RadarFramesResponse>();
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const load = useCallback(() => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setFailed(false);
    fetch("/api/places/v1/radar/frames", { signal: withTimeout(c.signal) })
      .then((r) => {
        if (!r.ok) throw new Error(`radar: HTTP ${r.status}`);
        return r.json() as Promise<RadarFramesResponse>;
      })
      .then((f) => setFrames(f))
      .catch((err: unknown) => {
        if (!c.signal.aborted && (err as Error).name !== "AbortError") setFailed(true);
      });
  }, []);
  useEffect(() => {
    if (!on) return;
    load();
    const timer = setInterval(() => !document.hidden && load(), REFRESH_MS);
    return () => {
      clearInterval(timer);
      controller.current?.abort();
    };
  }, [on, load]);
  return [on ? frames : undefined, load, on && failed];
}

/**
 * Rain radar overlay (DWD, with MeteoSwiss, GeoSphere Austria and OPERA drawn in) with a time
 * slider: the last hour, and a two-hour forecast in DWD's area.
 */
export function RadarLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const [frames, reload, framesFailed] = useRadarFrames(layers.radar);
  const [selected, setSelected] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const onAt = useRef(0);
  useEffect(() => {
    if (layers.radar) onAt.current = Date.now();
  }, [layers.radar]);
  const list = frames?.frames ?? [];
  const frame = selected && list.some((f) => f.id === selected) ? selected : frames?.now;
  // (read when a frame is asked for again: a refreshed frame list doesn't cancel that)
  const pictures = useRef<Picture[]>([]);
  pictures.current = frames && frame ? picturesOf(frames, frame) : [];

  useEffect(() => {
    if (!map || !frames || !frame) return;
    const wanted = picturesOf(frames, frame);
    const add = () => {
      for (const { id, url, bounds } of wanted) {
        if (map.getSource(id)) continue;
        map.addSource(id, { type: "image", url, coordinates: cornersOf(bounds) });
        // image sources carry no attribution of their own
        const source = map.getSource(id) as (ImageSource & { attribution?: string }) | undefined;
        if (source && id === SOURCE) source.attribution = attribution();
        // under the labels, and under the air quality dots when they are on
        const labels = map.getLayer("owm-air-stations")
          ? "owm-air-stations"
          : map.getStyle().layers.find((l) => l.type === "symbol")?.id;
        map.addLayer(
          {
            id,
            type: "raster",
            source: id,
            minzoom: frames.minZoom,
            metadata: { "owm:below-labels": true },
            paint: {
              "raster-opacity": 0.75,
              "raster-fade-duration": 0,
              // (its pixels end exactly at DWD's image: blended, a pale line would show there)
              ...(id === AROUND ? { "raster-resampling": "nearest" as const } : {}),
            },
          },
          labels,
        );
      }
    };
    if (!frames.around) remove(map, AROUND);
    add();
    // (a frame asked for again keeps its address: no plain request at each list refresh)
    for (const p of wanted)
      if (!shows(map, [p]))
        sourceOf(map, p.id)?.updateImage({ url: p.url, coordinates: cornersOf(p.bounds) });
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, frames, frame]);

  // loading state, and a fresh list of frames when a tile's frame is no longer offered
  useEffect(() => {
    if (!map || !layers.radar) return;
    // (not while a frame on screen is asked for again)
    const update = () => {
      setLoading(!loaded(map) && !sourceOf(map, SOURCE)?.url?.includes("&again="));
    };
    const onError = (e: MapErrorEvent & { sourceId?: string }) => {
      const ours = e.sourceId === SOURCE || e.sourceId === AROUND;
      if (ours && (e.error as { status?: number })?.status === 404) reload();
    };
    map.on("sourcedata", update);
    map.on("idle", update);
    map.on("error", onError);
    return () => {
      map.off("sourcedata", update);
      map.off("idle", update);
      map.off("error", onError);
    };
  }, [map, layers.radar, reload]);

  // a slow frame (or any in the first minute), while it stays on screen: again a little later
  const hasFrames = Boolean(frames);
  useEffect(() => {
    if (!map || !hasFrames || !frame || playing) return;
    // already there (the frame list refreshed with the same frame): nothing to time
    if (shows(map, pictures.current) && loaded(map)) return;
    const started = Date.now();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const check = () => {
      if (!map.getSource(SOURCE) || !loaded(map)) return;
      map.off("sourcedata", check);
      if (!asksAgain(Date.now() - started, Date.now() - onAt.current)) return;
      AGAIN_MS.forEach((ms, i) => {
        timers.push(
          setTimeout(() => {
            // (another address: the browser keeps the first answer; the server ignores `again`)
            for (const p of pictures.current)
              sourceOf(map, p.id)?.updateImage({
                url: `${p.url}&again=${i + 1}`,
                coordinates: cornersOf(p.bounds),
              });
          }, ms),
        );
      });
    };
    map.on("sourcedata", check);
    return () => {
      map.off("sourcedata", check);
      for (const t of timers) clearTimeout(t);
    };
  }, [map, hasFrames, frame, playing]);

  // off: remove the overlay
  useEffect(() => {
    if (!map || layers.radar) return;
    setPlaying(false);
    remove(map, AROUND);
    remove(map, SOURCE);
  }, [map, layers.radar]);

  // playing: the next frame only once this one is drawn (or after a while)
  // biome-ignore lint/correctness/useExhaustiveDependencies: restarts the wait for every frame
  useEffect(() => {
    if (!playing || !map || !list.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const step = () => {
      if (cancelled) return;
      const ready = loaded(map);
      const waited = Date.now() - started;
      if (waited >= PLAY_STEP_MS && (ready || waited >= MAX_FRAME_WAIT_MS)) {
        setSelected((current) => {
          const index = list.findIndex((f) => f.id === (current ?? frames?.now));
          return list[(index + 1) % list.length]?.id;
        });
        return;
      }
      timer = setTimeout(step, 150);
    };
    timer = setTimeout(step, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [playing, map, list, frame, frames?.now]);

  const index = useMemo(() => list.findIndex((f) => f.id === frame), [list, frame]);
  const navigating = useAppState().view === "navigating";
  // The drive's camera seldom settles. Keep the device clock during guidance.
  const view = useSettledView(map, layers.radar && !navigating);
  const zoneAt = useZoneAt();
  if (!layers.radar) return null;
  const state = stateOf(frames, framesFailed, view);
  // (DWD's frame list can take seconds: "loading" instead of an empty map)
  if (typeof state === "string")
    return (
      <LayerLegend
        icon="rain"
        title={t("layerRadar")}
        state={state}
        onRetry={reload}
        className="radar-state"
      />
    );
  const current = list[index];
  if (!frames || !current) return null;
  const at = new Date(current.time);
  const time = view ? formatTimeAt(at, zoneAt(view.center)) : formatTime(at);
  const label =
    current.id === frames.now
      ? `${t("radarNow")} · ${time}`
      : current.forecast
        ? `${time} · ${t("radarForecast")}`
        : time;
  // (without the rest of Europe there's nothing to tell apart)
  const area = current.forecast && frames.around ? t("radarForecastArea") : "";

  return (
    <InLayerStack>
      <div className="radar-bar" aria-busy={loading}>
        <button
          type="button"
          className="icon-button small"
          aria-label={playing ? t("radarPause") : t("radarPlay")}
          aria-pressed={playing}
          onClick={() => setPlaying((p) => !p)}
        >
          <Icon name={playing ? "pause" : "play"} size={16} />
        </button>
        <div className="radar-scale">
          <input
            type="range"
            min={0}
            max={list.length - 1}
            value={index}
            aria-label={t("radarTime")}
            aria-valuetext={area ? `${label}, ${area}` : label}
            onChange={(e) => {
              setPlaying(false);
              setSelected(list[Number(e.target.value)]?.id);
            }}
          />
          <LegendScale
            label={t("radarLegend")}
            colors={COLORS}
            ends={[t("radarLight"), t("radarHeavy")]}
          />
        </div>
        <span className={`radar-time${current.forecast ? " is-forecast" : ""}`}>
          {label}
          {loading ? <span className="radar-loading"> · {t("radarLoading")}</span> : null}
          {area && !loading ? <span className="radar-area">{area}</span> : null}
          {state ? <span className="radar-area">{stateText(state)}</span> : null}
        </span>
      </div>
    </InLayerStack>
  );
}
