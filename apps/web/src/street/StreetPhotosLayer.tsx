import type { ErrorEvent, MapLayerMouseEvent, MapSourceDataEvent } from "maplibre-gl";
import { useEffect, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { StreetViewer } from "./StreetViewer.tsx";

const SOURCE = "owm-street-photos";
const LAYERS = ["owm-street-sequences", "owm-street-pictures"];
const COLOR = "#0284c7";

/** Where open street-level photos exist (Panoramax); a click opens the nearest one. */
export function StreetPhotosLayer() {
  const map = useMap();
  const [layers] = useMapLayers();
  const [open, setOpen] = useState<LngLat>();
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
        minzoom: 8,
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
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 14, 3, 18, 5],
        },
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
    const onClick = (e: MapLayerMouseEvent) => setOpen([e.lngLat.lng, e.lngLat.lat]);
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
  return failed ? (
    <div className="radar-bar traffic-alert" role="status">
      <span>{t("streetPhotosUnavailable")}</span>
    </div>
  ) : null;
}
