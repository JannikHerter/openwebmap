import type { GeoJSONSource, MapMovementEvent } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { distanceM, type LngLat, lineLength } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { visibleCentre } from "../map/MapKeyboard.tsx";
import { useMap } from "../map/MapView.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { setMeasureBottom, useIsMobile, useSheetHeight } from "../ui/layout.ts";
import "./measureTool.css";

const SOURCE = "owm-measure";

interface Preview {
  from: { x: number; y: number };
  aim: { x: number; y: number };
  at: LngLat;
}

/** Leave committed points in MapLibre. Only the provisional segment moves with the camera. */
export function MeasureTool() {
  const { formatMeasuredDistance } = useDistances();
  const map = useMap();
  const { measure, view } = useAppState();
  const trip = useIsMobile() && view === "directions";
  const dispatch = useDispatch();
  const total = useMemo(() => (measure ? lineLength(measure) : 0), [measure]);
  const last = measure?.at(-1);
  const [preview, setPreview] = useState<Preview>();
  const bar = useRef<HTMLDivElement>(null);
  const aim = useRef<Preview["aim"]>(undefined);
  // Read the layout at the start of a gesture and when the panels resize, not every frame.
  const update = useCallback(
    (e?: MapMovementEvent) => {
      if (!map || !last || (!aim.current && !e?.originalEvent)) return;
      if (!aim.current || !e) aim.current = visibleCentre(map);
      if (!aim.current) return setPreview(undefined);
      const at = map.unproject([aim.current.x, aim.current.y]).toArray();
      setPreview({ from: map.project(last), aim: aim.current, at });
    },
    [map, last],
  );
  useSheetHeight(update);

  // Clear the padding when the toolbar leaves Directions, not on each new point.
  useEffect(() => {
    if (trip) return () => setMeasureBottom(0);
  }, [trip]);

  useEffect(() => {
    if (!map || !last) return;
    // A tap, Add point or Undo starts a fresh leg. Don't start one on an automatic camera move.
    aim.current = undefined;
    setPreview(undefined);
    map.on("move", update);
    return () => {
      map.off("move", update);
    };
  }, [map, last, update]);

  useEffect(() => {
    const read = () => {
      if (trip && bar.current) setMeasureBottom(bar.current.getBoundingClientRect().bottom);
      update();
    };
    const resize = new ResizeObserver(read);
    if (bar.current) resize.observe(bar.current);
    if (trip) {
      // Opening the legend can push the whole toolbar down.
      const layers = document.querySelector(".layer-stack");
      if (layers) resize.observe(layers);
      read();
    }
    return () => resize.disconnect();
  }, [trip, update]);

  useEffect(() => {
    if (!map) return;
    map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    // white casing keeps the dark line visible on the dark map and on imagery
    map.addLayer({
      id: "owm-measure-casing",
      type: "line",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": 5.5, "line-opacity": 0.9 },
    });
    map.addLayer({
      id: "owm-measure-line",
      type: "line",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#111827", "line-width": 2.5, "line-dasharray": [2, 1.5] },
    });
    map.addLayer({
      id: "owm-measure-points",
      type: "circle",
      source: SOURCE,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 5,
        "circle-color": "#fff",
        "circle-stroke-color": "#111827",
        "circle-stroke-width": 2,
      },
    });
    return () => {
      for (const id of ["owm-measure-points", "owm-measure-line", "owm-measure-casing"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  useEffect(() => {
    if (!map || !measure) return;
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: [
        ...(measure.length > 1
          ? [
              {
                type: "Feature" as const,
                geometry: { type: "LineString" as const, coordinates: measure },
                properties: {},
              },
            ]
          : []),
        ...measure.map((p) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: p },
          properties: {},
        })),
      ],
    });
  }, [map, measure]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Leave both keys to the field being edited, including a saved place's note.
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // Escape that closed something else first (a popup, an open dialog such as "?")
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        dispatch({ type: "stopMeasure" });
      }
      if (e.key === "Backspace") dispatch({ type: "measureUndo" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dispatch]);

  const reading = formatMeasuredDistance(
    total + (last && preview ? distanceM(last, preview.at) : 0),
  );
  // Screen readers hear the total once the map rests. Emptied first: adding the point keeps
  // the total, and the same words again are only read if the region changes.
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    if (!measure) return;
    setSpoken("");
    const timer = setTimeout(() => setSpoken(reading), 400);
    return () => clearTimeout(timer);
  }, [measure, reading]);

  if (!measure || !last) return null;
  const leg = preview && `M${preview.from.x} ${preview.from.y} L${preview.aim.x} ${preview.aim.y}`;
  return (
    <>
      {preview ? (
        <svg className="measure-aim" aria-hidden="true" fill="none">
          <path d={leg} stroke="white" strokeWidth="5" />
          <path d={leg} stroke="#111827" strokeWidth="2" />
          <g transform={`translate(${preview.aim.x} ${preview.aim.y})`}>
            <circle r="11" stroke="white" strokeWidth="5" />
            <circle r="11" stroke="#111827" strokeWidth="2" />
            <circle r="3" fill="#111827" stroke="white" strokeWidth="1.5" />
          </g>
        </svg>
      ) : null}
      <div
        ref={bar}
        className="measure-bar"
        role="status"
        aria-label={t("measureDistance")}
        aria-live="off"
      >
        <div>
          <strong className="measure-total">{reading}</strong>
          <span className="muted">{t("measureHint")}</span>
        </div>
        <button
          type="button"
          className="action primary"
          disabled={!preview}
          onClick={() => preview && dispatch({ type: "measureAdd", at: preview.at })}
        >
          {t("measureAdd")}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={measure.length < 2}
          onClick={() => dispatch({ type: "measureUndo" })}
        >
          {t("undo")}
        </button>
        <button type="button" className="action" onClick={() => dispatch({ type: "stopMeasure" })}>
          {t("done")}
        </button>
      </div>
      <span className="visually-hidden" aria-live="polite" data-testid="measure-announcement">
        {spoken}
      </span>
    </>
  );
}
