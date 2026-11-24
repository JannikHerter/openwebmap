import type { RadarFramesResponse } from "@openwebmap/shared";
import type { RasterTileSource } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";

const SOURCE = "owm-radar";
const LAYER = "owm-radar";
const REFRESH_MS = 5 * 60_000;
const PLAY_STEP_MS = 900;
const ATTRIBUTION = "Radar: Deutscher Wetterdienst";

const tilesOf = (frame: string) => [
  `${window.location.origin}/api/places/v1/radar/${frame}/{z}/{x}/{y}`,
];

function useRadarFrames(on: boolean): RadarFramesResponse | undefined {
  const [frames, setFrames] = useState<RadarFramesResponse>();
  useEffect(() => {
    if (!on) return;
    let controller: AbortController | undefined;
    const load = () => {
      controller?.abort();
      controller = new AbortController();
      fetch("/api/places/v1/radar/frames", { signal: controller.signal })
        .then((r) => (r.ok ? (r.json() as Promise<RadarFramesResponse>) : undefined))
        .then((f) => f && setFrames(f))
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      clearInterval(timer);
      controller?.abort();
    };
  }, [on]);
  return on ? frames : undefined;
}

/** Rain radar overlay (DWD) with a time slider: last hour and two-hour forecast. */
export function RadarLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const frames = useRadarFrames(layers.radar);
  const [selected, setSelected] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const list = frames?.frames ?? [];
  const frame = selected && list.some((f) => f.id === selected) ? selected : frames?.now;

  // a new set of frames (every 5 minutes) starts at the current one again
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the frames change
  useEffect(() => setSelected(undefined), [frames?.now]);

  useEffect(() => {
    if (!map || !frames || !frame) return;
    const add = () => {
      if (map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
        type: "raster",
        tiles: tilesOf(frame),
        tileSize: 256,
        minzoom: frames.minZoom,
        maxzoom: frames.maxZoom,
        bounds: frames.bounds,
        attribution: ATTRIBUTION,
      });
      const labels = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
      map.addLayer(
        {
          id: LAYER,
          type: "raster",
          source: SOURCE,
          metadata: { "owm:below-labels": true },
          paint: { "raster-opacity": 0.75, "raster-fade-duration": 0 },
        },
        labels,
      );
    };
    add();
    (map.getSource(SOURCE) as RasterTileSource | undefined)?.setTiles(tilesOf(frame));
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
    };
  }, [map, frames, frame]);

  // off: remove the overlay
  useEffect(() => {
    if (!map || layers.radar) return;
    if (map.getLayer(LAYER)) map.removeLayer(LAYER);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  }, [map, layers.radar]);

  useEffect(() => {
    if (!playing || !list.length) return;
    const timer = setInterval(() => {
      setSelected((current) => {
        const index = list.findIndex((f) => f.id === (current ?? frames?.now));
        return list[(index + 1) % list.length]?.id;
      });
    }, PLAY_STEP_MS);
    return () => clearInterval(timer);
  }, [playing, list, frames?.now]);

  const index = useMemo(() => list.findIndex((f) => f.id === frame), [list, frame]);
  if (!layers.radar || !frames || index < 0) return null;
  const current = list[index];
  const label = current
    ? `${formatTime(new Date(current.time))}${current.forecast ? ` · ${t("radarForecast")}` : ""}`
    : "";

  return (
    <div className="radar-bar">
      <button
        type="button"
        className="icon-button small"
        aria-label={playing ? t("radarPause") : t("radarPlay")}
        aria-pressed={playing}
        onClick={() => setPlaying((p) => !p)}
      >
        <Icon name={playing ? "pause" : "play"} size={16} />
      </button>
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
      <span className={`radar-time${current?.forecast ? " forecast" : ""}`}>{label}</span>
    </div>
  );
}
