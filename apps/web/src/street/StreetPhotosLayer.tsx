import type { ErrorEvent, MapLayerMouseEvent, MapSourceDataEvent } from "maplibre-gl";
import { useEffect, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { useMapLayers } from "../map/layers.ts";
import { trafficReportAt } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import { Icon } from "../ui/Icon.tsx";
import { onOpenStreetPhotos } from "./open.ts";
import { StreetViewer } from "./StreetViewer.tsx";

const SOURCE = "owm-street-photos";
const LAYERS = ["owm-street-sequences", "owm-street-pictures", "owm-street-hit"];
/** Lines 1–3 px wide are hard to hit: an invisible wide copy takes the clicks. */
const HIT_LAYER = "owm-street-hit";
/**
 * Below this zoom no coverage is drawn (the tiles start there). Zoom 10 is where the scale
 * bar shows 3 km; further out the lines cover whole regions and say little.
 */
const MIN_ZOOM = 10;
const HINT_KEY = "street-hint-done";
const COLOR = "#0284c7";

/** Where open street-level photos exist (Panoramax); a click opens the nearest one. */
export function StreetPhotosLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const [open, setOpen] = useState<LngLat>();
  // from the map's context menu ("Street photos here"), with or without the layer
  useEffect(() => onOpenStreetPhotos(setOpen), []);
  /** How to use the layer, until dismissed or a photo was opened from it once. */
  const [hintDone, setHintDone] = useState(() => readStored(HINT_KEY, false));
  const finishHint = () => {
    setHintDone(true);
    writeStored(HINT_KEY, true);
  };
  const [zoomedOut, setZoomedOut] = useState(false);
  useEffect(() => {
    if (!map || !layers.streetPhotos) return;
    const update = () => setZoomedOut(map.getZoom() < MIN_ZOOM);
    update();
    map.on("zoomend", update);
    return () => {
      map.off("zoomend", update);
    };
  }, [map, layers.streetPhotos]);
  /** Tiles failed (Panoramax down): say so, an empty layer looks like "no photos here". */
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!map || !layers.streetPhotos) {
      setFailed(false);
      return;
    }
    const onError = (e: ErrorEvent & { sourceId?: string }) => {
      if (e.sourceId === SOURCE) setFailed(true);
    };
    const onData = (e: MapSourceDataEvent) => {
      if (e.sourceId === SOURCE && e.tile) setFailed(false);
    };
    map.on("error", onError);
    map.on("sourcedata", onData);
    return () => {
      map.off("error", onError);
      map.off("sourcedata", onData);
    };
  }, [map, layers.streetPhotos]);

  useEffect(() => {
    if (!map) return;
    const add = () => {
      if (!layers.streetPhotos || map.getSource(SOURCE)) return;
      map.addSource(SOURCE, {
        type: "vector",
        tiles: [`${window.location.origin}/api/places/v1/street/tiles/{z}/{x}/{y}`],
        minzoom: MIN_ZOOM,
        maxzoom: 15,
        attribution: '<a href="https://panoramax.fr" target="_blank" rel="noopener">Panoramax</a>',
      });
      map.addLayer({
        id: "owm-street-sequences",
        type: "line",
        source: SOURCE,
        "source-layer": "sequences",
        metadata: { "owm:below-labels": true },
        layout: { "line-cap": "round" },
        paint: {
          "line-color": COLOR,
          "line-opacity": 0.7,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 14, 3, 18, 5],
        },
      });
      map.addLayer({
        id: HIT_LAYER,
        type: "line",
        source: SOURCE,
        "source-layer": "sequences",
        metadata: { "owm:below-labels": true },
        paint: { "line-color": "rgba(0, 0, 0, 0)", "line-width": 16 },
      });
      map.addLayer({
        id: "owm-street-pictures",
        type: "circle",
        source: SOURCE,
        "source-layer": "pictures",
        minzoom: 17,
        metadata: { "owm:below-labels": true },
        paint: {
          "circle-color": COLOR,
          "circle-radius": 4,
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 1,
        },
      });
    };
    const remove = () => {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
    if (layers.streetPhotos) add();
    else remove();
    const onClick = (e: MapLayerMouseEvent) => {
      if (trafficReportAt(map, e.point)) return;
      setOpen([e.lngLat.lng, e.lngLat.lat]);
      // opened from the layer once: the hint has done its job
      setHintDone(true);
      writeStored(HINT_KEY, true);
    };
    const pointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const unpointer = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("style.load", add);
    for (const id of LAYERS) {
      map.on("click", id, onClick);
      map.on("mouseenter", id, pointer);
      map.on("mouseleave", id, unpointer);
    }
    return () => {
      map.off("style.load", add);
      for (const id of LAYERS) {
        map.off("click", id, onClick);
        map.off("mouseenter", id, pointer);
        map.off("mouseleave", id, unpointer);
      }
    };
  }, [map, layers.streetPhotos]);

  if (open)
    return (
      <StreetViewer
        lngLat={open}
        name={t("layerStreetPhotos")}
        onClose={() => setOpen(undefined)}
      />
    );
  if (failed)
    return (
      <div className="radar-bar traffic-alert" role="status">
        <span>{t("streetPhotosUnavailable")}</span>
      </div>
    );
  if (!layers.streetPhotos || (hintDone && !zoomedOut)) return null;
  return (
    <div className="radar-bar street-hint" role="status">
      <Icon name="camera" size={18} />
      <span>{t(zoomedOut ? "streetPhotosZoomIn" : "streetPhotosHint")}</span>
      {zoomedOut ? null : (
        <button type="button" className="icon-button" aria-label={t("close")} onClick={finishHint}>
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}
