import type * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import { useCallback, useEffect, useRef } from "react";
import { formatDuration } from "../lib/format.ts";
import { bboxOf, cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { mapPadding, useSheetHeight } from "../ui/layout.ts";

const SOURCE = "owm-routes";

const LABELS = "owm-route-labels";

/** A rounded box that stretches around the label text (`icon-text-fit`). */
function addPill(map: maplibregl.Map, id: string, color: string) {
  if (map.hasImage(id)) return;
  const ratio = 2;
  const w = 24 * ratio;
  const h = 20 * ratio;
  const r = 10 * ratio;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.fill();
  map.addImage(id, ctx.getImageData(0, 0, w, h), {
    pixelRatio: ratio,
    // the straight middle stretches, the rounded ends don't
    stretchX: [[r, w - r]],
    stretchY: [[r - 1, r + 1]],
    content: [r, 2 * ratio, w - r, h - 2 * ratio],
  });
}

function ensureLayers(map: maplibregl.Map) {
  addPill(map, "owm-pill-selected", "#1d4ed8");
  addPill(map, "owm-pill", "#475569");
  if (!map.getSource(LABELS)) {
    map.addSource(LABELS, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    // travel time next to each route line, so alternatives can be compared on the map
    map.addLayer({
      id: "owm-route-time",
      type: "symbol",
      source: LABELS,
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["case", ["get", "selected"], 15, 13],
        "text-padding": 6,
        "icon-image": ["case", ["get", "selected"], "owm-pill-selected", "owm-pill"],
        "icon-text-fit": "both",
        "icon-text-fit-padding": [2, 6, 2, 6],
        "icon-allow-overlap": false,
        "symbol-sort-key": ["case", ["get", "selected"], 0, 1],
        "text-allow-overlap": false,
      },
      paint: {
        // white on a pill in the route's colour: readable on the line, the map and photos
        "text-color": "#ffffff",
      },
    });
  }
  if (map.getSource(SOURCE)) return;
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const meta = { "owm:below-labels": true };
  map.addLayer(
    {
      id: "owm-route-alt",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["!", ["get", "selected"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#94a3b8",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 8],
        "line-opacity": 0.9,
      },
    },
    before,
  );
  map.addLayer(
    {
      id: "owm-route-casing",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["get", "selected"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#1e40af",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 6, 14, 11],
      },
    },
    before,
  );
  map.addLayer(
    {
      id: "owm-route",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["get", "selected"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#3b82f6",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 8],
      },
    },
    before,
  );
}

/** Draws the routes and fits the map to them when new routes arrive. */
export function RouteLayer() {
  const map = useMap();
  const { routes, selectedRoute, view, routeStatus, waypoints } = useAppState();
  const dispatch = useDispatch();
  const fittedFor = useRef<string | undefined>(undefined);
  const fittedBounds = useRef<[number, number, number, number] | undefined>(undefined);
  const viewRef = useRef(view);
  viewRef.current = view;

  /** Fits the map to the current routes, keeping them clear of the panel / bottom sheet. */
  const fit = useCallback(
    (duration: number) => {
      const b = fittedBounds.current;
      if (!map || !b) return;
      map.fitBounds(
        [
          [b[0], b[1]],
          [b[2], b[3]],
        ],
        { padding: mapPadding(40), duration },
      );
    },
    [map],
  );

  // no route: still show where the trip goes, so the user sees what was asked for
  const ends = waypoints.flatMap((w) => (w ? [w.lngLat] : []));
  const endsKey = JSON.stringify(ends);
  useEffect(() => {
    if (!map || (routeStatus !== "no-route" && routeStatus !== "too-far")) return;
    const pts = JSON.parse(endsKey) as LngLat[];
    if (pts.length < 2) return;
    const [w, s, e, n] = bboxOf(pts);
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: mapPadding(60), duration: 600, maxZoom: 14 },
    );
  }, [map, routeStatus, endsKey]);

  useEffect(() => {
    if (!map) return;
    ensureLayers(map);
    const onStyle = () => ensureLayers(map);
    const onClick = (e: MapLayerMouseEvent) => {
      const index = e.features?.[0]?.properties?.index;
      if (typeof index === "number") dispatch({ type: "selectRoute", index });
    };
    const pointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const unpointer = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("style.load", onStyle);
    map.on("click", "owm-route-alt", onClick);
    map.on("mouseenter", "owm-route-alt", pointer);
    map.on("mouseleave", "owm-route-alt", unpointer);
    return () => {
      map.off("style.load", onStyle);
      map.off("click", "owm-route-alt", onClick);
      map.off("mouseenter", "owm-route-alt", pointer);
      map.off("mouseleave", "owm-route-alt", unpointer);
    };
  }, [map, dispatch]);

  useEffect(() => {
    if (!map) return;
    const visible = view === "directions" || view === "navigating";
    const data = {
      type: "FeatureCollection" as const,
      features: visible
        ? routes.map((r, i) => ({
            type: "Feature" as const,
            properties: { index: i, selected: i === selectedRoute },
            geometry: { type: "LineString" as const, coordinates: r.shape },
          }))
        : [],
    };
    // selected route last so it is drawn on top
    data.features.sort((a, b) => Number(a.properties.selected) - Number(b.properties.selected));
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data);
    // labels at different points along each route so they don't sit on top of each other
    (map.getSource(LABELS) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: visible
        ? routes.map((r, i) => {
            const cum = cumulative(r.shape);
            const at = (cum[cum.length - 1] ?? 0) * ([0.5, 0.35, 0.65][i % 3] ?? 0.5);
            return {
              type: "Feature" as const,
              properties: { label: formatDuration(r.timeS), selected: i === selectedRoute },
              geometry: { type: "Point" as const, coordinates: pointAlong(r.shape, cum, at).point },
            };
          })
        : [],
    });

    const first = routes[0];
    if (visible && first && view !== "navigating") {
      const key = routes.map((r) => r.id + r.lengthM).join("|");
      if (fittedFor.current !== key) {
        fittedFor.current = key;
        const bounds = routes.reduce<[number, number, number, number]>((acc, r) => {
          const [w, s, e, n] = bboxOf(r.shape);
          return [
            Math.min(acc[0], w),
            Math.min(acc[1], s),
            Math.max(acc[2], e),
            Math.max(acc[3], n),
          ];
        }, bboxOf(first.shape));
        fittedBounds.current = bounds;
        fit(600);
      }
    }
    if (!visible) {
      fittedFor.current = undefined;
      fittedBounds.current = undefined;
    }
  }, [map, routes, selectedRoute, view, fit]);

  // Refit when the sidebar/bottom sheet changes size (e.g. route list appears, sheet collapsed)
  const refitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSheetChange = useCallback(() => {
    clearTimeout(refitTimer.current);
    refitTimer.current = setTimeout(() => {
      if (viewRef.current === "directions") fit(300);
    }, 150);
  }, [fit]);
  useSheetHeight(onSheetChange);

  return null;
}
