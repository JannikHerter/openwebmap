import type { RadarFramesResponse } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import type { ImageSource, ErrorEvent as MapErrorEvent } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";

const SOURCE = "owm-radar";
const LAYER = "owm-radar";
const REFRESH_MS = 5 * 60_000;
/** Shortest time a frame stays on screen while playing. */
const PLAY_STEP_MS = 1000;
/** A frame DWD hasn't rendered for us yet takes seconds; playing waits, but not forever. */
const MAX_FRAME_WAIT_MS = 8000;
/**
 * A frame that took this long may be DWD's alone: the server gives the Swiss and Austrian data
 * 6 s, then draws them in once they are there (apps/places radar.ts). Asked again after each
 * of AGAIN_MS (GeoSphere's first answer for a run takes 20–47 s).
 */
const SLOW_MS = 5000;
const AGAIN_MS = [15_000, 60_000];
/**
 * In the first minute after the radar is turned on, any frame shown is asked for again: the
 * server may have made it (fast, from memory) before GeoSphere's run came, and an image
 * source can't tell.
 */
const COLD_MS = 60_000;
/**
 * DWD's and GeoSphere Austria's open data are CC BY 4.0, which asks for a link to the licence
 * (`licenses.ts`), and so is MeteoSwiss's (opendatadocs.meteoswiss.ch terms of use). The two drawn into DWD's frames
 * in Switzerland and Austria (apps/places/src/radar/).
 */
const attribution = (): string => {
  const cc = `<a href="${licenseUrl("CC BY 4.0")}" target="_blank" rel="license noopener">CC BY 4.0</a>`;
  return `${t("attrRadar")} Deutscher Wetterdienst (${cc}), MeteoSwiss (${cc}), GeoSphere Austria (${cc})`;
};

/**
 * One image per frame, covering the whole radar area (apps/places/src/radar.ts). `sources`:
 * the national products this client credits (`attribution`), drawn in only then.
 */
const imageOf = (frame: string) =>
  `${window.location.origin}/api/places/v1/radar/${frame}/image?sources=meteoswiss,geosphere`;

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

/** Rain radar overlay (DWD) with a time slider: last hour and two-hour forecast. */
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

  useEffect(() => {
    if (!map || !frames || !frame) return;
    const add = () => {
      if (map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
        type: "image",
        url: imageOf(frame),
        coordinates: cornersOf(frames.bounds),
      });
      // image sources carry no attribution of their own
      const source = map.getSource(SOURCE) as (ImageSource & { attribution?: string }) | undefined;
      if (source) source.attribution = attribution();
      // under the labels, and under the air quality dots when they are on
      const labels = map.getLayer("owm-air-stations")
        ? "owm-air-stations"
        : map.getStyle().layers.find((l) => l.type === "symbol")?.id;
      map.addLayer(
        {
          id: LAYER,
          type: "raster",
          source: SOURCE,
          minzoom: frames.minZoom,
          metadata: { "owm:below-labels": true },
          paint: { "raster-opacity": 0.75, "raster-fade-duration": 0 },
        },
        labels,
      );
    };
    add();
    const source = map.getSource(SOURCE) as ImageSource | undefined;
    // (a frame asked for again keeps its address: no plain request at each list refresh)
    if (source && !source.url?.startsWith(imageOf(frame)))
      source.updateImage({ url: imageOf(frame), coordinates: cornersOf(frames.bounds) });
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
      const source = map.getSource(SOURCE) as ImageSource | undefined;
      setLoading(
        Boolean(source) && !map.isSourceLoaded(SOURCE) && !source?.url?.includes("&again="),
      );
    };
    const onError = (e: MapErrorEvent & { sourceId?: string }) => {
      if (e.sourceId === SOURCE && (e.error as { status?: number })?.status === 404) reload();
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
  useEffect(() => {
    if (!map || !frames || !frame || playing) return;
    // already there (the frame list refreshed with the same frame): nothing to time
    const shown = map.getSource(SOURCE) as ImageSource | undefined;
    if (shown?.url?.startsWith(imageOf(frame)) && map.isSourceLoaded(SOURCE)) return;
    const started = Date.now();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const check = () => {
      if (!map.getSource(SOURCE) || !map.isSourceLoaded(SOURCE)) return;
      map.off("sourcedata", check);
      if (Date.now() - started < SLOW_MS && Date.now() - onAt.current > COLD_MS) return;
      AGAIN_MS.forEach((ms, i) => {
        timers.push(
          setTimeout(() => {
            const source = map.getSource(SOURCE) as ImageSource | undefined;
            // (another address: the browser keeps the first answer; the server ignores `again`)
            source?.updateImage({
              url: `${imageOf(frame)}&again=${i + 1}`,
              coordinates: cornersOf(frames.bounds),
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
  }, [map, frames, frame, playing]);

  // off: remove the overlay
  useEffect(() => {
    if (!map || layers.radar) return;
    setPlaying(false);
    if (map.getLayer(LAYER)) map.removeLayer(LAYER);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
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
      const ready = !map.getSource(SOURCE) || map.isSourceLoaded(SOURCE);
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
  if (layers.radar && framesFailed && !frames)
    return (
      <div className="radar-bar" role="alert">
        <span>{t("radarUnavailable")}</span>{" "}
        <button type="button" className="link-button" onClick={reload}>
          {t("tryAgain")}
        </button>
      </div>
    );
  // DWD's frame list can take seconds: say that it's coming instead of an empty map
  if (layers.radar && !frames && !framesFailed)
    return (
      <div className="radar-bar" role="status">
        <span className="muted">{t("radarFramesLoading")}</span>
      </div>
    );
  if (!layers.radar || !frames || index < 0) return null;
  const current = list[index];
  const label = current
    ? current.id === frames.now
      ? `${t("radarNow")} · ${formatTime(new Date(current.time))}`
      : `${formatTime(new Date(current.time))}${current.forecast ? ` · ${t("radarForecast")}` : ""}`
    : "";

  return (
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
          aria-valuetext={label}
          onChange={(e) => {
            setPlaying(false);
            setSelected(list[Number(e.target.value)]?.id);
          }}
        />
        <div className="radar-legend" role="img" aria-label={t("radarLegend")}>
          <span>{t("radarLight")}</span>
          <span className="radar-gradient" aria-hidden />
          <span>{t("radarHeavy")}</span>
        </div>
      </div>
      <span className={`radar-time${current?.forecast ? " forecast" : ""}`}>
        {label}
        {loading ? <span className="radar-loading"> · {t("radarLoading")}</span> : null}
      </span>
    </div>
  );
}
