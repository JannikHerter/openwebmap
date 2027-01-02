import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { bearingDeg } from "../lib/geo.ts";
import { speechLanguage, t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { withOneLanguage } from "../nav/wording.ts";
import { StreetViewer } from "../street/StreetViewer.tsx";
import { Icon } from "../ui/Icon.tsx";
import { mapPadding, useSheetHeight } from "../ui/layout.ts";
import { maneuverIcon } from "./maneuvers.ts";
import type { Route } from "./valhalla.ts";
import "./turnPreview.css";

/** Reuse the route already on the map. The list stays mounted at its scroll position. */
export function TurnPreview({
  map,
  shape,
  maneuvers,
  endNote,
  initial,
  onClose,
}: Pick<Route, "shape" | "maneuvers"> & {
  map: MapLibreMap;
  endNote?: string;
  initial: number;
  onClose: () => void;
}) {
  const { formatManeuverDistance } = useDistances();
  const [index, setIndex] = useState(initial);
  const [photos, setPhotos] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const step = maneuvers[index];
  const i = step?.beginShapeIndex ?? -1;
  const at = shape[i];

  useLayoutEffect(() => {
    back.current?.focus();
    const before = {
      center: map.getCenter(),
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      padding: map.getPadding(),
    };
    return () => {
      map.jumpTo(before);
    };
  }, [map]);

  useEffect(() => {
    if (photos) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [photos, onClose]);

  useEffect(() => {
    if (!at) return;
    const element = document.createElement("div");
    element.className = "turn-marker";
    const marker = new gl.Marker({ element }).setLngLat(at).addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, at]);

  // Face along the approach so the geometry agrees with the arrow. The first step
  // has only a departure. StreetViewer moves the camera itself until it closes.
  useSheetHeight(
    useCallback(() => {
      if (!at || photos) return;
      const from = shape[i - 1];
      const to = shape[i + 1];
      const bearing = from ? bearingDeg(from, at) : to ? bearingDeg(at, to) : 0;
      map.jumpTo({ center: at, zoom: 17.5, bearing, pitch: 0, padding: mapPadding() });
    }, [at, i, map, photos, shape]),
  );

  if (!step || !at) return null;
  const note = index === maneuvers.length - 1 ? endNote : undefined;
  const instruction = note ?? withOneLanguage(step.instruction, step.streetNames, speechLanguage);
  return (
    <section className="turn-preview">
      <header className="panel-header">
        <button
          type="button"
          className="icon-button"
          ref={back}
          aria-label={t("back")}
          onClick={onClose}
        >
          <Icon name="back" />
        </button>
        <h1>{t("stepNumber", { n: index + 1, total: maneuvers.length })}</h1>
        {[-1, 1].map((delta) => {
          const next = maneuvers[index + delta];
          return (
            <button
              type="button"
              className="icon-button"
              key={delta}
              aria-label={t(delta < 0 ? "previousStep" : "nextStep")}
              disabled={!next || !shape[next.beginShapeIndex]}
              onClick={() => {
                setPhotos(false);
                setIndex(index + delta);
              }}
            >
              <Icon name={delta < 0 ? "chevron-left" : "chevron-right"} />
            </button>
          );
        })}
      </header>
      <div className="turn-details">
        <Icon name={maneuverIcon(step)} size={36} />
        <div>
          <div aria-live="polite">
            <strong>
              <bdi lang={note ? undefined : speechLanguage}>{instruction}</bdi>
            </strong>
            {step.lengthM > 0 && (
              <div className="muted">
                {t("stepLength", { distance: formatManeuverDistance(step.lengthM) })}
              </div>
            )}
          </div>
          {navigator.onLine && (
            <button type="button" className="action" onClick={() => setPhotos(true)}>
              <Icon name="camera" size={18} /> {t("streetPhotos")}
            </button>
          )}
        </div>
      </div>
      {photos && <StreetViewer lngLat={at} name={instruction} onClose={() => setPhotos(false)} />}
    </section>
  );
}
