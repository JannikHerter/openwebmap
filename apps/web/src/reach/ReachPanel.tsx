import type { FeatureCollection } from "geojson";
import type { ExpressionSpecification, GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { LngLat } from "../lib/geo.ts";
import { type Failure, failureOf } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { reachChoice, useAppState, useDispatch } from "../state.tsx";
import { TransitError } from "../transit/motis.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding } from "../ui/layout.ts";
import { fetchIsochrone } from "./isochrone.ts";
import { TransitReach } from "./TransitReach.tsx";
import { fetchTransitArea, leavingFrom, type TransitArea } from "./transitArea.ts";

const SOURCE = "owm-reach";
/** A time typed is asked for once it is whole: each area is much work for the server. */
const TYPING_MS = 500;
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

const MODES = [
  { mode: "auto", icon: "car", label: "car" },
  { mode: "transit", icon: "transit", label: "transit" },
  { mode: "bicycle", icon: "bike", label: "bike" },
  { mode: "pedestrian", icon: "walk", label: "walk" },
] as const;

/** Draws the reachable area; removed again when the view is left. */
function useReachLayer(data: FeatureCollection | undefined, at: LngLat | undefined) {
  const map = useMap();
  const dark = useDark();
  useEffect(() => {
    if (!map) return;
    if (!map.getSource(SOURCE)) {
      const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
      const metadata = { "owm:below-labels": true };
      map.addSource(SOURCE, { type: "geojson", data: EMPTY });
      map.addLayer(
        {
          id: "owm-reach-fill",
          type: "fill",
          source: SOURCE,
          metadata,
          paint: {
            "fill-color": "#16a34a",
            "fill-opacity": 0.18,
          },
        },
        before,
      );
      map.addLayer(
        {
          id: "owm-reach-line",
          type: "line",
          source: SOURCE,
          metadata,
          paint: {
            "line-color": "#15803d",
            // by public transport one area lies in the other: the closer, the darker
            // (far away the edges would hide the area)
            "line-width": [
              ...["interpolate", ["linear"], ["zoom"]],
              ...[7, ["match", ["get", "step"], "inner", 0.25, 0.75]],
              ...[11, ["match", ["get", "step"], "inner", 1, 2]],
            ] as unknown as ExpressionSpecification,
            "line-opacity": ["match", ["get", "step"], "inner", 0.6, 0.8],
          },
        },
        before,
      );
      map.addLayer({
        id: "owm-reach-label",
        type: "symbol",
        source: SOURCE,
        filter: ["has", "label"],
        layout: {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 14,
          // (beside its point where another label is above it)
          "text-variable-anchor": ["bottom", "right", "left", "top"],
          "text-radial-offset": 0.3,
          "text-padding": 4,
        },
        paint: { "text-halo-width": 2 },
      });
    }
    return () => {
      for (const id of ["owm-reach-label", "owm-reach-line", "owm-reach-fill"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    map.setPaintProperty("owm-reach-line", "line-color", dark ? "#4ade80" : "#15803d");
    map.setPaintProperty("owm-reach-fill", "fill-opacity", dark ? 0.25 : 0.18);
    map.setPaintProperty("owm-reach-label", "text-color", dark ? "#bbf7d0" : "#14532d");
    map.setPaintProperty("owm-reach-label", "text-halo-color", dark ? "#111418" : "#ffffff");
  }, [map, dark]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the place comes with its area
  useEffect(() => {
    if (!map) return;
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data ?? EMPTY);
    // (without an area: the place)
    const bbox = data && (bboxOfCollection(data) ?? (at && [...at, ...at]));
    if (bbox)
      map.fitBounds(bbox, {
        ...fitPadding(map),
        duration: 600,
        maxZoom: 15,
      });
  }, [map, data]);
}

function bboxOfCollection(fc: FeatureCollection): [number, number, number, number] | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number") {
      minX = Math.min(minX, c[0]);
      maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]);
      maxY = Math.max(maxY, c[1]);
    } else if (Array.isArray(c)) {
      for (const x of c) visit(x);
    }
  };
  for (const f of fc.features)
    if (f.geometry && "coordinates" in f.geometry) visit(f.geometry.coordinates);
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : undefined;
}

/** "Reachable within 15 min by bike" around a place. */
export function ReachPanel() {
  const { place, mode, options, reachMinutes, transitTime } = useAppState();
  const [offered, minutes] = reachChoice(mode, reachMinutes);
  const dispatch = useDispatch();
  const [data, setData] = useState<FeatureCollection | TransitArea | undefined>();
  const [status, setStatus] = useState<"loading" | "ready" | "busy" | "missing" | Failure>(
    "loading",
  );
  useReachLayer(data, place?.lngLat);
  const [opened] = useState(Date.now);
  const time = leavingFrom(transitTime, opened);
  const asked = useRef(time);

  const key = JSON.stringify([place?.lngLat, mode, options, minutes, mode === "transit" && time]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the inputs
  useEffect(() => {
    if (!place) return;
    const controller = new AbortController();
    setData(undefined);
    setStatus("loading");
    const { signal } = controller;
    const ask = () => {
      asked.current = time;
      (mode === "transit"
        ? fetchTransitArea(place.lngLat, minutes, time, options, signal)
        : fetchIsochrone(place.lngLat, minutes, mode, options, signal)
      )
        .then((fc) => {
          if (signal.aborted) return;
          setData(fc);
          setStatus("ready");
        })
        .catch((err: unknown) => {
          // Cancelling while reading the body can surface as a routing error.
          if (signal.aborted) return;
          const transit = err instanceof TransitError ? err : undefined;
          // (a server from before there was this)
          setStatus(transit?.busy ? "busy" : transit?.noRoute ? "missing" : failureOf(err));
        });
    };
    const typed = setTimeout(ask, mode === "transit" && time !== asked.current ? TYPING_MS : 0);
    return () => {
      clearTimeout(typed);
      controller.abort();
    };
  }, [key]);

  if (!place) return null;
  return (
    <section className="reach" aria-label={t("reachable")}>
      <h2>{t("reachTitle", { min: minutes })}</h2>
      <p className="muted">{place.isPin ? t("droppedPin") : place.name}</p>
      <div className="modes" role="tablist">
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            role="tab"
            aria-selected={mode === m.mode}
            className={mode === m.mode ? "mode active" : "mode"}
            onClick={() => dispatch({ type: "setMode", mode: m.mode })}
          >
            <Icon name={m.icon} />
            <span>{t(m.label)}</span>
          </button>
        ))}
      </div>
      <div className="chips reach-minutes">
        {offered.map((min) => (
          <button
            key={min}
            type="button"
            aria-pressed={minutes === min}
            className={`chip-button${minutes === min ? " active" : ""}`}
            onClick={() => dispatch({ type: "setReachMinutes", minutes: min })}
          >
            {t("minutesShort", { n: min })}
          </button>
        ))}
      </div>
      {status === "loading" ? <p className="status">{t("reachLoading")}</p> : null}
      {status === "error" ? <p className="status error">{t("reachError")}</p> : null}
      {status === "too-many" ? <p className="status error">{t("tooManyRequests")}</p> : null}
      {status === "busy" ? <p className="status error">{t("transitBusy")}</p> : null}
      {status === "missing" ? <p className="status error">{t("reachNoTransit")}</p> : null}
      {mode === "transit" ? (
        <TransitReach
          at={place.lngLat}
          time={time}
          area={status === "ready" && data && "none" in data ? data : undefined}
        />
      ) : (
        <p className="hint">{mode === "auto" ? t("reachHintCar") : t("reachHint")}</p>
      )}
      <button
        type="button"
        className="action primary"
        onClick={() => dispatch({ type: "openDirections", from: place })}
      >
        <Icon name="directions" />
        <span>{t("directionsFromHere")}</span>
      </button>
    </section>
  );
}
