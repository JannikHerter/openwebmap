import type { GeoJSONSource } from "maplibre-gl";
import { useEffect } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { lineLength } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { useAppState, useDispatch } from "../state.tsx";

const SOURCE = "owm-measure";

/** Distance measuring: points from map clicks, a dashed line and the total length. */
export function MeasureTool() {
  const { formatDistance } = useDistances();
  const map = useMap();
  const { measure } = useAppState();
  const dispatch = useDispatch();
  const total = measure ? lineLength(measure) : 0;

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
      // Escape that closed something else first (a popup, an open dialog such as "?")
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        dispatch({ type: "stopMeasure" });
      }
      if (e.key === "Backspace" && !(e.target instanceof HTMLInputElement))
        dispatch({ type: "measureUndo" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dispatch]);

  if (!measure) return null;
  return (
    <div className="measure-bar" role="status" aria-label={t("measureDistance")}>
      <div>
        <strong className="measure-total">{formatDistance(total)}</strong>
        <span className="muted">{measure.length < 2 ? t("measureHint") : t("measureMore")}</span>
      </div>
      <button
        type="button"
        className="link-button"
        disabled={measure.length < 2}
        onClick={() => dispatch({ type: "measureUndo" })}
      >
        {t("undo")}
      </button>
      <button
        type="button"
        className="action primary"
        onClick={() => dispatch({ type: "stopMeasure" })}
      >
        {t("done")}
      </button>
    </div>
  );
}
