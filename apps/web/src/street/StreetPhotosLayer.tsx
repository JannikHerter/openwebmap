import type { StreetPicture, StreetPictureRef } from "@openwebmap/shared";
import type {
  CircleLayerSpecification,
  ErrorEvent,
  ExpressionSpecification,
  MapLayerMouseEvent,
  MapSourceDataEvent,
} from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { useMapLayers } from "../map/layers.ts";
import { trafficReportAt } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { onOpenStreetPhotos } from "./open.ts";
import { DOT_ZOOM, watchViewpoints } from "./viewpoints.ts";

/** The place card has the viewer's code too: App fetches both once the map has drawn. */
export const StreetViewer = lazyNamed(() => import("./StreetViewer.tsx"), "StreetViewer");

const SOURCE = "owm-street-photos";
const DOTS = "owm-street-viewpoints";
const DOT_LAYERS = ["owm-street-pictures", "owm-street-picture-hit"] as const;
/** Panoramax's dots of the whole screen, from the coverage tiles: they have ids, no licence. */
const TILE_DOT_LAYERS = ["owm-street-tile-pictures", "owm-street-tile-picture-hit"] as const;
const LAYERS = ["owm-street-sequences", ...TILE_DOT_LAYERS, ...DOT_LAYERS, "owm-street-hit"];
/** Lines 1–3 px wide are hard to hit: an invisible wide copy takes the clicks. */
const HIT_LAYER = "owm-street-hit";
/**
 * Below this zoom no coverage is drawn (the tiles start there). Zoom 10 is where the scale
 * bar shows 3 km; further out the lines cover whole regions and say little.
 */
const MIN_ZOOM = 10;
const HINT_KEY = "street-hint-done";
const COLOR = "#0284c7";

/** Photos as filled dots, panoramas as rings, with a larger target around them for fingers. */
function dotLayers(
  [dot, hit]: readonly [string, string],
  panorama: ExpressionSpecification,
  rest: Omit<CircleLayerSpecification, "id" | "type" | "paint">,
): CircleLayerSpecification[] {
  return [
    {
      id: dot,
      type: "circle",
      ...rest,
      paint: {
        "circle-color": ["case", panorama, "#fff", COLOR],
        "circle-radius": ["case", panorama, 5, 4],
        "circle-stroke-color": ["case", panorama, COLOR, "#fff"],
        "circle-stroke-width": 2,
      },
    },
    {
      id: hit,
      type: "circle",
      ...rest,
      paint: {
        "circle-color": "transparent",
        "circle-radius": matchMedia("(pointer: coarse)").matches ? 14 : 7,
      },
    },
  ];
}

/** Sequence lines search nearby. Dots open the exact photo, even outside a sequence. */
export function StreetPhotosLayer({ browsing }: { browsing: boolean }) {
  const map = useMap();
  const [layers] = useMapLayers();
  const { measure, picking, view } = useAppState();
  const selecting = useRef(false);
  selecting.current = Boolean(measure) || picking !== undefined || view === "addPlace";
  const [open, setOpen] = useState<{
    lngLat: LngLat;
    selected?: StreetPicture | StreetPictureRef;
  }>();
  // from the map's context menu ("Street photos here"), with or without the layer
  useEffect(() => onOpenStreetPhotos((lngLat) => setOpen({ lngLat })), []);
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
    const pictures = new Map<string, StreetPicture>();
    const show = (items: StreetPicture[]) => {
      pictures.clear();
      for (const p of items) pictures.set(p.id, p);
      updateOverlay(map, DOTS, DOT_LAYERS, {
        type: "FeatureCollection",
        features: items.map((p) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: p.lngLat },
          properties: { id: p.id, panorama: p.panorama },
        })),
      });
    };
    const add = () => {
      if (map.getSource(SOURCE)) return;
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
      for (const layer of dotLayers(TILE_DOT_LAYERS, ["==", ["get", "type"], "equirectangular"], {
        source: SOURCE,
        "source-layer": "pictures",
        minzoom: 17,
        metadata: { "owm:below-labels": true },
      }))
        map.addLayer(layer);
      map.addSource(DOTS, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const before = map.getLayer("owm-events-icon") ? "owm-events-icon" : undefined;
      for (const layer of dotLayers(DOT_LAYERS, ["get", "panorama"], {
        source: DOTS,
        minzoom: DOT_ZOOM,
        layout: { visibility: "none" },
      }))
        map.addLayer(layer, before);
      if (pictures.size) show([...pictures.values()]);
    };
    const remove = () => {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(DOTS)) map.removeSource(DOTS);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
    if (!layers.streetPhotos) return remove();
    add();
    const stop = browsing ? watchViewpoints(map, show) : undefined;
    if (!browsing) show([]);
    const onClick = (e: MapLayerMouseEvent) => {
      if (selecting.current || trafficReportAt(map, e.point)) return;
      let selected: StreetPicture | StreetPictureRef | undefined;
      let lngLat: LngLat = [e.lngLat.lng, e.lngLat.lat];
      let best = Infinity;
      for (const { geometry, properties } of e.features ?? []) {
        if (geometry.type !== "Point") continue;
        const at = geometry.coordinates as LngLat;
        const { x, y } = map.project(at);
        const distance = Math.hypot(x - e.point.x, y - e.point.y);
        if (distance >= best) continue;
        const { id, first_sequence: collection } = properties;
        const picture = pictures.get(id) ?? (collection && { collection, id });
        if (!picture) continue;
        selected = picture;
        lngLat = at;
        best = distance;
      }
      setOpen({ lngLat, selected });
      // opened from the layer once: the hint has done its job
      setHintDone(true);
      writeStored(HINT_KEY, true);
    };
    map.on("style.load", add);
    map.on("click", LAYERS, onClick);
    return () => {
      stop?.();
      map.off("style.load", add);
      map.off("click", LAYERS, onClick);
    };
  }, [map, layers.streetPhotos, browsing]);

  if (open)
    return (
      <StreetViewer
        lngLat={open.lngLat}
        selected={open.selected}
        name={t("layerStreetPhotos")}
        onClose={() => setOpen(undefined)}
      />
    );
  if (failed)
    return (
      <div className="radar-bar street-alert" role="status">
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
