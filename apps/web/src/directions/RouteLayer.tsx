import type { FeatureCollection } from "geojson";
import type * as maplibregl from "maplibre-gl";
import type { MapLayerMouseEvent } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDuration } from "../lib/format.ts";
import { bboxOf, cumulative, distanceM, type LngLat, pointAlong } from "../lib/geo.ts";
import { dotAt, ROUTE_ALTERNATIVES } from "../map/MapInteractions.tsx";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { addPill } from "../map/pill.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import type { TraveledLine } from "../nav/progress.ts";
import { isMovingParked } from "../parking/parked.ts";
import { tripShown, useAppState, useDispatch } from "../state.tsx";
import { fitTrip, useTripRefit } from "../ui/layout.ts";
import { usePanelView } from "../ui/tripCard.ts";
import { missedStops, stopsToReach } from "./missedStops.ts";
import { type CongestionSpan, fetchRouteTraffic } from "./routeTraffic.ts";
import { isMotorised, type Route } from "./valhalla.ts";

const SOURCE = "owm-routes";
// First a layer that 3D driving leaves visible: `updateOverlay` goes by the first one.
const ROUTE_LAYERS = [
  "owm-route",
  "owm-route-casing",
  "owm-route-alt",
  "owm-walk-alt-casing",
  "owm-walk-alt",
  "owm-walk-casing",
  "owm-walk",
] as const;
/** Busy stretches of the selected route, drawn over it in the traffic colours. */
const TRAFFIC_SOURCE = "owm-route-traffic";
/** While navigating, how often the route's traffic colours are fetched again. */
const TRAFFIC_REFRESH_MS = 120_000;

const LABELS = "owm-route-labels";
const TIME_LAYER = "owm-route-time";
const HAS_TIME = ["has", "label"] satisfies maplibregl.ExpressionSpecification;
/** While navigating, the part of the route already driven: over the route and its traffic. */
const TRAVELED_SOURCE = "owm-route-traveled";
const TRAVELED_PREFIX = "owm-route-traveled-prefix";
/** Dots from where the route ends to the place itself, where no way of the trip leads there. */
const GAP_SOURCE = "owm-route-gap";
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const NO_CONGESTION: CongestionSpan[] = [];

function drawPart(map: maplibregl.Map, source: string, lines: LngLat[][] | undefined) {
  updateOverlay(map, source, [`${source}-casing`, source], {
    type: "FeatureCollection",
    features: (lines ?? []).map((coordinates) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates },
    })),
  });
}

export function showTraveled(map: maplibregl.Map, line?: TraveledLine, previous?: TraveledLine) {
  if (line?.prefix !== previous?.prefix) drawPart(map, TRAVELED_PREFIX, line?.prefix);
  drawPart(map, TRAVELED_SOURCE, line?.end);
}

/**
 * Reserving a marker's space also displaces place names. Stop at the zoom where
 * the nearest time anchor is a quarter tile (128px) away, beyond a time shifted
 * to one side. MapLibre checks the filter at whole tile zooms as the map moves.
 * At zoom 0 a quarter tile spans about 10,000 km at the equator.
 */
function markerZoom(coordinates: LngLat, anchors: LngLat[]) {
  const nearest = Math.min(...anchors.map((p) => distanceM(p, coordinates)));
  const quarter = 10_000_000 * Math.cos((coordinates[1] * Math.PI) / 180);
  return Math.log2(quarter / Math.max(1, nearest));
}

function ensureLayers(map: maplibregl.Map) {
  addPill(map, "owm-pill-selected", "#1d4ed8");
  addPill(map, "owm-pill", "#475569");
  if (!map.getSource(LABELS)) {
    map.addSource(LABELS, { type: "geojson", data: EMPTY });
    // travel time next to each route line, so alternatives can be compared on the map
    map.addLayer({
      id: TIME_LAYER,
      type: "symbol",
      source: LABELS,
      filter: HAS_TIME,
      layout: {
        "text-field": ["get", "label"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["case", ["get", "selected"], 15, 13],
        "text-padding": 6,
        // On a short map both endpoints can crowd the middle stop. Try the diagonals
        // when there is no room above, below or beside it, even for an alternative.
        "text-variable-anchor": [
          "center",
          "top",
          "bottom",
          "right",
          "left",
          "top-right",
          "bottom-left",
          "top-left",
          "bottom-right",
        ],
        "text-offset": [2.2, 1.3],
        "icon-image": ["case", ["get", "selected"], "owm-pill-selected", "owm-pill"],
        "icon-text-fit": "both",
        "icon-text-fit-padding": [2, 6, 2, 6],
        "symbol-sort-key": ["case", ["get", "selected"], 0, 1],
      },
      paint: {
        // white on a pill in the route's colour: readable on the line, the map and photos
        "text-color": "#ffffff",
      },
    });
    // MapLibre places this layer first. With zero-size icons the padding alone
    // reserves space for the DOM markers. The 18px start and 22px stops are centred.
    // The 30 × 40 destination pin extends up from its tip, with 2px to spare on each side.
    map.addLayer({
      id: "owm-route-stops",
      type: "symbol",
      source: LABELS,
      filter: ["<", ["zoom"], ["number", ["get", "until"], 0]],
      layout: {
        "icon-image": "owm-pill",
        "icon-allow-overlap": true,
        "icon-size": 0,
        "icon-padding": ["case", ["get", "end"], ["literal", [42, 17, 2, 17]], 12],
      },
    });
  }
  const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const meta = { "owm:below-labels": true };
  // Smaller and further apart than the dots of a walking route: nobody planned this part.
  // Below the routes, so it seems to go on from where they end.
  map.addSource(GAP_SOURCE, { type: "geojson", data: EMPTY });
  for (const casing of [true, false]) {
    map.addLayer(
      {
        id: casing ? `${GAP_SOURCE}-casing` : GAP_SOURCE,
        type: "line",
        source: GAP_SOURCE,
        metadata: meta,
        layout: { visibility: "none", "line-cap": "round" },
        paint: {
          "line-color": casing ? "#ffffff" : "#475569",
          "line-width": casing ? 7 : 4,
          // the same distance between the dots, in widths of each line
          "line-dasharray": [0, casing ? 12 / 7 : 3],
        },
      },
      before,
    );
  }
  map.addLayer(
    {
      id: "owm-route-alt",
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["all", ["!", ["get", "walk"]], ["!", ["get", "selected"]]],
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
      filter: ["all", ["!", ["get", "walk"]], ["get", "selected"]],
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
      filter: ["all", ["!", ["get", "walk"]], ["get", "selected"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#3b82f6",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 8],
      },
    },
    before,
  );
  // Round, zero-length dashes make dots. Dash spacing is in line widths, so the
  // wider white rim needs a proportionally shorter interval to stay centred.
  for (const selected of [false, true]) {
    const id = selected ? "owm-walk" : "owm-walk-alt";
    const line = {
      type: "line",
      source: SOURCE,
      metadata: meta,
      filter: ["all", ["get", "walk"], ["==", ["get", "selected"], selected]],
      layout: { "line-cap": "round", "line-join": "round" },
    } satisfies Omit<maplibregl.LineLayerSpecification, "id">;
    map.addLayer(
      {
        ...line,
        id: `${id}-casing`,
        paint: {
          "line-color": "#ffffff",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 6, 14, 9],
          "line-dasharray": [0, 1.5],
        },
      },
      before,
    );
    map.addLayer(
      {
        ...line,
        id,
        paint: {
          "line-color": selected ? "#1d4ed8" : "#64748b",
          "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 6],
          "line-dasharray": [0, 2.25],
        },
      },
      before,
    );
  }
  map.addSource(TRAFFIC_SOURCE, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "owm-route-traffic",
      type: "line",
      source: TRAFFIC_SOURCE,
      metadata: meta,
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        // the colours of the live traffic layer (traffic/TrafficLayer.tsx)
        "line-color": [
          "match",
          ["get", "level"],
          "moderate",
          "#eab308",
          "slow",
          "#f97316",
          "#dc2626",
        ],
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 4, 14, 8],
      },
    },
    before,
  );
  // the way driven in grey, as wide as the route with its casing: the way ahead stands out
  const parts = [TRAVELED_PREFIX, TRAVELED_SOURCE];
  for (const source of parts) map.addSource(source, { type: "geojson", data: EMPTY });
  // Both fills above both casings, so neither round cap draws a dark seam at the join.
  for (const casing of [true, false]) {
    for (const source of parts) {
      map.addLayer(
        {
          id: casing ? `${source}-casing` : source,
          type: "line",
          source,
          metadata: meta,
          layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": casing ? "#6b7280" : "#9ca3af",
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              6,
              casing ? 6 : 4,
              14,
              casing ? 11 : 8,
            ],
          },
        },
        before,
      );
    }
  }
}

/** The busy stretches of a car route leaving now; looked up again every `refreshMs`. */
function useRouteTraffic(route: Route | undefined, refreshMs?: number): CongestionSpan[] {
  const [spans, setSpans] = useState<{
    shape: LngLat[];
    costing: string;
    spans: CongestionSpan[];
  }>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(() => setTick((n) => n + 1), refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs]);
  // The comparison time and better road labels arrive later, on the same line.
  const shape = route?.shape;
  const costing = route?.costing;
  const live = costing && isMotorised(costing) && route?.departAt === undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` asks again for the same route
  useEffect(() => {
    if (!shape || !costing || !live) return;
    const controller = new AbortController();
    fetchRouteTraffic({ shape, costing }, controller.signal)
      .then((found) => setSpans({ shape, costing, spans: found }))
      .catch(() => {}); // no colours: the plain route line
    return () => controller.abort();
  }, [shape, costing, live, tick]);
  // another route: never the colours of the one before
  return live && spans && spans.shape === shape && spans.costing === costing
    ? spans.spans
    : NO_CONGESTION;
}

/** Draws the routes and fits the map to them when new routes arrive. */
export function RouteLayer({ driving3d }: { driving3d: boolean }) {
  const map = useMap();
  const state = useAppState();
  const { routes, selectedRoute, view, routeStatus, waypoints, rentals } = state;
  // (beside a small card the trip can be changed: the new route is fitted then too)
  const inDirections = usePanelView() === "directions";
  const dispatch = useDispatch();
  const fittedFor = useRef<string | typeof state.gpxPreview>(undefined);
  const visible = (tripShown(state) && !rentals) || view === "navigating";
  const preview = visible ? state.gpxPreview : undefined;
  const active = visible && (routes.length > 0 || !!preview);
  const congestion = useRouteTraffic(
    visible ? routes[selectedRoute] : undefined,
    view === "navigating" ? TRAFFIC_REFRESH_MS : undefined,
  );
  const fittedBounds = useRef<[number, number, number, number] | undefined>(undefined);
  const noRoute = routeStatus === "no-route" || routeStatus === "too-far";

  /** Fits the map to the current routes, keeping them clear of the panel / bottom sheet. */
  const fit = useCallback(
    (duration: number) => {
      const b = fittedBounds.current;
      // Sheet resizes and late alternatives must leave the camera on the previewed turn.
      if (!map || !b || document.querySelector(".turn-preview")) return;
      fitTrip(map, b, noRoute ? { margin: 60, duration, maxZoom: 14 } : { duration });
    },
    [map, noRoute],
  );

  // With no route, keep just the requested endpoints in view as the sheet and satellite
  // note settle. Drop them when the user changes the trip.
  const ends = waypoints.flatMap((w) => (w ? [w.lngLat] : []));
  const endsKey = JSON.stringify(ends);
  useEffect(() => {
    if (!map || !noRoute) return;
    fittedFor.current = undefined;
    const pts = JSON.parse(endsKey) as LngLat[];
    fittedBounds.current = pts.length >= 2 ? bboxOf(pts) : undefined;
    fit(600);
    return () => {
      fittedBounds.current = undefined;
    };
  }, [map, noRoute, endsKey, fit]);

  useEffect(() => {
    if (!map || !active) return;
    ensureLayers(map);
    const onStyle = () => ensureLayers(map);
    const onClick = (e: MapLayerMouseEvent) => {
      if (dotAt(map, e.point)) return; // the dot on it opens instead
      if (isMovingParked()) return; // the car goes there (MapInteractions)
      const index = e.features?.[0]?.properties?.index;
      if (typeof index === "number") dispatch({ type: "selectRoute", index });
    };
    map.on("style.load", onStyle);
    map.on("click", ROUTE_ALTERNATIVES, onClick);
    return () => {
      map.off("style.load", onStyle);
      map.off("click", ROUTE_ALTERNATIVES, onClick);
    };
  }, [map, active, dispatch]);

  useEffect(() => {
    if (!map) return;
    updateOverlay(map, TRAFFIC_SOURCE, ["owm-route-traffic"], {
      type: "FeatureCollection",
      features: visible
        ? congestion.map((c) => ({
            type: "Feature" as const,
            properties: { level: c.level },
            geometry: { type: "LineString" as const, coordinates: c.coordinates },
          }))
        : [],
    });
  }, [map, congestion, visible]);

  useEffect(() => {
    if (!map) return;
    const route = active ? routes[selectedRoute] : undefined;
    // the line still on the map belongs to the trip before the change
    if (route && routeStatus !== "ready") return;
    const missed = route ? missedStops(route, stopsToReach(waypoints)) : [];
    updateOverlay(map, GAP_SOURCE, [`${GAP_SOURCE}-casing`, GAP_SOURCE], {
      type: "FeatureCollection",
      features: missed
        // on the way, what was left of the way to the start is behind
        .filter((m) => m.index > 0 || view !== "navigating")
        .map((m) => ({
          type: "Feature" as const,
          properties: {},
          geometry: { type: "LineString" as const, coordinates: m.line },
        })),
    });
  }, [map, active, routes, selectedRoute, routeStatus, waypoints, view]);

  // Match Markers: the start dot disappears when navigating from the current location.
  const navigating = view === "navigating";
  const hideStart = navigating && waypoints[0]?.isMyLocation;
  const stopsKey = !active || driving3d ? "" : hideStart ? JSON.stringify(ends.slice(1)) : endsKey;
  const drawn = useRef<
    | {
        map: maplibregl.Map;
        routes: Route[];
        selectedRoute: number;
        stopsKey: string;
        navigating: boolean;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    if (!map) return;
    // Moving the start, starting navigation and late route details can leave the lines unchanged.
    // Calling setData here would tile the same routes again in the workers.
    const last = drawn.current;
    const sameRoutes =
      active &&
      last?.map === map &&
      last.selectedRoute === selectedRoute &&
      routes.length === last.routes.length &&
      routes.every((r, i) => {
        const prev = last.routes[i];
        return r.shape === prev?.shape && r.timeS === prev.timeS && r.costing === prev.costing;
      });
    if (sameRoutes && last.stopsKey === stopsKey && last.navigating === navigating) return;
    drawn.current =
      active && !preview ? { map, routes, selectedRoute, stopsKey, navigating } : undefined;
    const data = {
      type: "FeatureCollection" as const,
      features: visible
        ? routes.map((r, i) => ({
            type: "Feature" as const,
            properties: {
              index: i,
              selected: i === selectedRoute,
              walk: r.costing === "pedestrian",
            },
            geometry: { type: "LineString" as const, coordinates: r.shape },
          }))
        : [],
    };
    if (preview) {
      for (const track of preview)
        for (const coordinates of track.segments) {
          if (coordinates.length >= 2)
            data.features.push({
              type: "Feature",
              properties: { index: 0, selected: true, walk: false },
              geometry: { type: "LineString", coordinates },
            });
        }
    }
    // selected route last so it is drawn on top
    data.features.sort((a, b) => Number(a.properties.selected) - Number(b.properties.selected));
    if (!sameRoutes) updateOverlay(map, SOURCE, ROUTE_LAYERS, data);
    // labels at different points along each route so they don't sit on top of each other
    const anchors: LngLat[] = [];
    const labels: FeatureCollection = {
      type: "FeatureCollection",
      features: visible
        ? routes.map((r, i) => {
            const cum = cumulative(r.shape);
            const at = (cum[cum.length - 1] ?? 0) * ([0.5, 0.35, 0.65][i % 3] ?? 0.5);
            const coordinates = pointAlong(r.shape, cum, at).point;
            // Only the times shown below need room, just the alternatives during guidance.
            if (stopsKey && (!navigating || i !== selectedRoute)) anchors.push(coordinates);
            return {
              type: "Feature" as const,
              properties: { label: formatDuration(r.timeS), selected: i === selectedRoute },
              geometry: { type: "Point" as const, coordinates },
            };
          })
        : [],
    };
    if (anchors.length) {
      const stops = JSON.parse(stopsKey) as LngLat[];
      for (const [i, coordinates] of stops.entries()) {
        labels.features.push({
          type: "Feature",
          properties: { end: i === stops.length - 1, until: markerZoom(coordinates, anchors) },
          geometry: { type: "Point", coordinates },
        });
      }
    }
    updateOverlay(map, LABELS, ["owm-route-stops", TIME_LAYER], labels);
  }, [map, routes, selectedRoute, visible, active, stopsKey, navigating, preview]);

  // A new route can also make the layers visible again via updateOverlay.
  // biome-ignore lint/correctness/useExhaustiveDependencies: after each redraw above
  useEffect(() => {
    if (!map || !active) return;
    for (const id of ["owm-route-alt", TIME_LAYER]) {
      map.setLayoutProperty(id, "visibility", driving3d ? "none" : "visible");
    }
    // On the way, the trip bar has the time left. The whole trip's would contradict it.
    map.setFilter(
      TIME_LAYER,
      navigating ? ["all", HAS_TIME, ["!", ["get", "selected"]]] : HAS_TIME,
    );
  }, [map, routes, selectedRoute, driving3d, active, navigating]);

  // Keep the casing, congestion and travelled line in register as the camera moves
  // in for the turn. Reuse the route tiles, including when switching back to 2D.
  useEffect(() => {
    if (!map || !active || !driving3d) return;
    const widths = new Map<string, maplibregl.DataDrivenPropertyValueSpecification<number>>();
    for (const id of [
      "owm-route",
      "owm-route-casing",
      "owm-route-traffic",
      "owm-route-traveled",
      "owm-route-traveled-casing",
      "owm-route-traveled-prefix",
      "owm-route-traveled-prefix-casing",
    ]) {
      const rim = id.endsWith("-casing") ? 2 : 0;
      const width = map.getPaintProperty(id, "line-width");
      if (width !== undefined) widths.set(id, width);
      map.setPaintProperty(id, "line-width", [
        "interpolate",
        ["exponential", 2],
        ["zoom"],
        16,
        5 + rim,
        18,
        10 + rim,
        19,
        19 + rim,
      ]);
    }
    return () => {
      for (const [id, width] of widths) map.setPaintProperty(id, "line-width", width);
    };
  }, [map, active, driving3d]);

  useEffect(() => {
    if (!map) return;
    if (preview && inDirections) {
      if (fittedFor.current === preview) return;
      fittedFor.current = preview;
      fittedBounds.current = bboxOf(preview.flatMap((t) => t.segments.flat()));
      fit(600);
      return;
    }
    const first = routes[0];
    if (visible && first && inDirections) {
      const key = endsKey + routes.map((r) => r.id + r.lengthM).join("|");
      if (fittedFor.current !== key) {
        fittedFor.current = key;
        // Valhalla snaps the route to roads. The pins stay where the user placed them.
        const bounds = routes.reduce<[number, number, number, number]>(
          (acc, r) => {
            const [w, s, e, n] = bboxOf(r.shape);
            return [
              Math.min(acc[0], w),
              Math.min(acc[1], s),
              Math.max(acc[2], e),
              Math.max(acc[3], n),
            ];
          },
          bboxOf(JSON.parse(endsKey) as LngLat[]),
        );
        fittedBounds.current = bounds;
        fit(600);
      }
    }
    if (!visible) {
      fittedFor.current = undefined;
      fittedBounds.current = undefined;
    }
  }, [map, routes, inDirections, visible, fit, endsKey, preview]);

  useTripRefit(map, view, fittedBounds, fit);

  return null;
}
