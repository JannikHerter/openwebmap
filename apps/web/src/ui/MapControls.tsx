import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { TILT_3D, useMap } from "../map/MapView.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "./Icon.tsx";

export function MapControls() {
  const map = useMap();
  const { trafficVisible } = useAppState();
  const dispatch = useDispatch();
  const geolocate = useRef<maplibregl.GeolocateControl | null>(null);
  const [tilted, setTilted] = useState(false);

  useEffect(() => {
    if (!map) return;
    const update = () => setTilted(map.getPitch() > TILT_3D);
    update();
    map.on("pitchend", update);
    return () => {
      map.off("pitchend", update);
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    // The built-in control draws the blue dot + accuracy circle; we hide its button and
    // trigger it from our own UI.
    const control = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true },
      trackUserLocation: true,
      showAccuracyCircle: true,
    });
    map.addControl(control, "bottom-right");
    geolocate.current = control;
    return () => {
      map.removeControl(control);
      geolocate.current = null;
    };
  }, [map]);

  return (
    <div className="map-controls">
      <button
        type="button"
        className="map-button"
        title={t("zoomIn")}
        aria-label={t("zoomIn")}
        onClick={() => map?.zoomIn()}
      >
        <Icon name="plus" />
      </button>
      <button
        type="button"
        className="map-button"
        title={t("zoomOut")}
        aria-label={t("zoomOut")}
        onClick={() => map?.zoomOut()}
      >
        <Icon name="minus" />
      </button>
      <button
        type="button"
        className="map-button"
        title={t("locate")}
        aria-label={t("locate")}
        onClick={() => geolocate.current?.trigger()}
      >
        <Icon name="locate" />
      </button>
      <button
        type="button"
        className={`map-button${tilted ? " active" : ""}`}
        title={t("view3d")}
        aria-label={t("view3d")}
        aria-pressed={tilted}
        onClick={() =>
          map?.easeTo({
            pitch: tilted ? 0 : 60,
            // buildings only exist from z14; zoom in when tilting from far out
            ...(!tilted && map.getZoom() < 15 ? { zoom: 16 } : {}),
            duration: 700,
          })
        }
      >
        <Icon name="cube" />
      </button>
      <button
        type="button"
        className={`map-button${trafficVisible ? " active" : ""}`}
        title={t("trafficLayer")}
        aria-label={t("trafficLayer")}
        aria-pressed={trafficVisible}
        onClick={() => dispatch({ type: "setTrafficVisible", visible: !trafficVisible })}
      >
        <Icon name="traffic" />
      </button>
    </div>
  );
}
