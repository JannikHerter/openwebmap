import type { Feature } from "geojson";
import type { ExpressionSpecification, FilterSpecification } from "maplibre-gl";
import { useEffect } from "react";
import { useDark } from "../lib/theme.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useAppState } from "../state.tsx";
import { FILE_LINE, FILE_POINTS } from "./fileLayers.ts";
import type { OpenFile } from "./openFile.ts";

const SOURCE = "owm-file";
const FILL = "owm-file-fill";
const CASING = "owm-file-casing";
const ENDS = "owm-file-ends";
const NAMES = "owm-file-names";
const LINE_NAMES = "owm-file-line-names";
const LAYERS = [LINE_NAMES, NAMES, ENDS, FILE_POINTS, FILE_LINE, CASING, FILL];
/** No colour of ours: routes are blue, transit has its lines' colours, hikes are red. */
const COLOR = "#c026d3";
/** The trip and its route are drawn over the file. */
const ROUTES_START = "owm-route-alt";

/** What the file has, as it has it: each segment a line of its own, with nothing across a gap. */
export function featuresOf({ drawing, places }: Pick<OpenFile, "drawing" | "places">): Feature[] {
  const features: Feature[] = [];
  const add = (geometry: Feature["geometry"], properties: Feature["properties"]) =>
    features.push({ type: "Feature", geometry, properties });
  for (const [shape, { name, lines, areas }] of drawing.entries()) {
    for (const coordinates of areas) add({ type: "Polygon", coordinates }, { shape, name });
    for (const { points } of lines) {
      if (points.length > 1) add({ type: "LineString", coordinates: points }, { shape, name });
      // a recording that was stopped at once
      else if (points[0]) add({ type: "Point", coordinates: points[0] }, { shape, name });
    }
    const start = lines[0]?.points[0];
    const end = lines.at(-1)?.points.at(-1);
    if (start && end && start !== end) {
      add({ type: "Point", coordinates: end }, { shape, end: "end" });
      add({ type: "Point", coordinates: start }, { shape, end: "start" });
    }
  }
  for (const [item, { lngLat, name }] of places.entries())
    add({ type: "Point", coordinates: lngLat }, { item, name });
  return features;
}

/** The opened file on the map, in every view, under the trip. */
export function FileLayer() {
  const map = useMap();
  const { file, fileShape } = useAppState();
  const dark = useDark();

  useEffect(() => {
    if (!map || !file) return;
    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: featuresOf(file) },
    });
    const below = {
      source: SOURCE,
      metadata: { "owm:below-labels": true },
    };
    const before = [ROUTES_START, LABELS_START_LAYER].find((id) => map.getLayer(id));
    const point: ExpressionSpecification = ["==", ["geometry-type"], "Point"];
    const lines: FilterSpecification = ["!", point];
    const round = { "line-cap": "round", "line-join": "round" } as const;
    map.addLayer(
      {
        ...below,
        id: FILL,
        type: "fill",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": COLOR, "fill-opacity": 0.15 },
      },
      before,
    );
    map.addLayer(
      {
        ...below,
        id: CASING,
        type: "line",
        filter: lines,
        layout: round,
        paint: { "line-color": "#ffffff" },
      },
      before,
    );
    map.addLayer(
      {
        ...below,
        id: FILE_LINE,
        type: "line",
        filter: lines,
        layout: round,
        paint: { "line-color": COLOR },
      },
      before,
    );
    const circle = {
      type: "circle",
      source: SOURCE,
      paint: { "circle-color": COLOR, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
    } as const;
    map.addLayer({
      ...circle,
      id: FILE_POINTS,
      filter: ["all", point, ["!", ["has", "end"]]],
      paint: { ...circle.paint, "circle-radius": 6 },
    });
    // where the selected track starts (a ring) and ends (a dot)
    const isStart: ExpressionSpecification = ["==", ["get", "end"], "start"];
    map.addLayer({
      ...circle,
      id: ENDS,
      filter: ["has", "end"],
      paint: {
        "circle-radius": 5,
        "circle-color": ["case", isStart, "#ffffff", COLOR],
        "circle-stroke-color": ["case", isStart, COLOR, "#ffffff"],
        "circle-stroke-width": ["case", isStart, 3, 2],
      },
    });
    const name: ExpressionSpecification = ["get", "name"];
    const text = { "text-field": name, "text-font": ["Noto Sans Medium"], "text-size": 12 };
    map.addLayer({
      id: NAMES,
      type: "symbol",
      source: SOURCE,
      filter: ["!=", ["geometry-type"], "LineString"],
      layout: { ...text, "text-offset": [0, 0.8], "text-anchor": "top", "text-max-width": 9 },
      paint: { "text-halo-width": 1.5 },
    });
    map.addLayer({
      id: LINE_NAMES,
      type: "symbol",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { ...text, "symbol-placement": "line", "text-offset": [0, 1] },
      paint: { "text-halo-width": 1.5 },
    });
    return () => {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map, file]);

  useEffect(() => {
    if (!map || !file) return;
    const selected: ExpressionSpecification = ["==", ["get", "shape"], fileShape ?? -1];
    const none = fileShape === undefined;
    map.setPaintProperty(FILE_LINE, "line-width", ["case", selected, 5, 3]);
    map.setPaintProperty(CASING, "line-width", ["case", selected, 9, 6]);
    for (const id of [FILE_LINE, CASING])
      map.setPaintProperty(id, "line-opacity", none ? 1 : ["case", selected, 1, 0.6]);
    map.setFilter(ENDS, ["all", ["has", "end"], selected]);
    // (again when the theme changes: the layers are carried over into the other style)
    for (const id of [NAMES, LINE_NAMES]) {
      map.setPaintProperty(id, "text-color", dark ? "#f5d0fe" : "#86198f");
      map.setPaintProperty(id, "text-halo-color", dark ? "#111827" : "#ffffff");
    }
  }, [map, file, fileShape, dark]);
  return null;
}
