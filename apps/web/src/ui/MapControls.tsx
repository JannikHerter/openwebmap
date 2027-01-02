import type * as maplibregl from "maplibre-gl";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDistances } from "../lib/DistanceSettings.tsx";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { gl } from "../map/gl.ts";
import { useMapLayers } from "../map/layers.ts";
import { visibleCentre } from "../map/MapKeyboard.tsx";
import { prepareView, TILT_3D, useMap } from "../map/MapView.tsx";
import { GUIDANCE_MAX_ACCURACY_M } from "../nav/gps.ts";
import { useMovingParked } from "../parking/parked.ts";
import { lastPosition, notePosition } from "../search/pivot.ts";
import { useAppState } from "../state.tsx";
import { useTraffic } from "../traffic/shown.ts";
import { Icon } from "./Icon.tsx";
import { InLayerStack } from "./LayerLegend.tsx";
import { LayersPanel } from "./LayersPanel.tsx";
import { LocationDialog } from "./LocationDialog.tsx";
import { mapPadding } from "./layout.ts";

/**
 * Just above 60°, where MapLibre starts lowering tile detail towards the horizon: at exactly
 * 60° it loads about three times the tiles and draw calls and misses 60 frames/s on a mid-range GPU.
 */
const VIEW_3D_PITCH = 61;
/** An older position isn't offered for sharing (the Android app has the same limit). */
const FIX_MAX_AGE_MS = 60_000;

export function MapControls({
  navigation,
  onReachLayers,
}: {
  navigation?: { following: boolean; follow3d: boolean; setFollow3d: (on: boolean) => void };
  /** A finger, pointer or the keyboard is on the layers button: fetch what the picker may need. */
  onReachLayers?: () => void;
}) {
  const { formatDistance } = useDistances();
  const map = useMap();
  const { view, measure, picking } = useAppState();
  const traffic = useTraffic();
  const movingParked = useMovingParked();
  /** A tap on the map picks a spot: the dot must not take it. */
  const selecting = measure || picking !== undefined || view === "addPlace" || movingParked;
  const navigating = !!navigation;
  const [accuracy, setAccuracy] = useState<number | "denied">();
  const [dot, setDot] = useState<HTMLElement | null>(null);
  const [snapshot, setSnapshot] = useState<LngLat | "locating" | "stale">();
  const geolocate = useRef<maplibregl.GeolocateControl | null>(null);
  const [mapTilted, setMapTilted] = useState(false);
  const tilted = navigation?.following ? navigation.follow3d : mapTilted;
  const [layersOpen, setLayersOpen] = useState(false);
  const [layers] = useMapLayers();
  const closeLayers = useCallback(() => setLayersOpen(false), []);

  const zoomBy = (step: 1 | -1, { nativeEvent }: MouseEvent) => {
    if (!map) return;
    prepareView(map.getCenter().toArray(), map.getZoom() + step);
    // like MapLibre's own buttons: tells the user's zoom from the app's camera moves
    const by = { originalEvent: nativeEvent };
    const aim = measure && visibleCentre(map);
    if (aim) map.easeTo({ zoom: map.getZoom() + step, around: map.unproject([aim.x, aim.y]) }, by);
    else if (step === 1) map.zoomIn({}, by);
    else map.zoomOut({}, by);
  };

  const toggle3d = () => {
    // The follow camera applies the choice on this fix and the next. While panned,
    // tilt in place too, without pulling the map back to the driver's position.
    navigation?.setFollow3d(!tilted);
    if (navigation?.following) return;
    map?.easeTo({
      pitch: tilted ? 0 : VIEW_3D_PITCH,
      // buildings only exist from z14: zoom in when tilting from far out — unless the
      // terrain layer is on, where a tilted overview of the hills is the point
      ...(!tilted && map.getZoom() < 15 && !layers.terrain ? { zoom: 16 } : {}),
      ...(!tilted && layers.terrain && map.getZoom() < 10 ? { zoom: 10 } : {}),
      duration: 700,
    });
  };

  useEffect(() => {
    if (!map) return;
    const update = () => setMapTilted(map.getPitch() > TILT_3D);
    update();
    map.on("pitchend", update);
    return () => {
      map.off("pitchend", update);
    };
  }, [map]);

  useEffect(() => {
    // Navigation has its own watch, marker and camera. A second blue dot would still
    // follow positions too coarse for guidance.
    if (!map || navigating) return;
    // The built-in control draws the blue dot + accuracy circle; we hide its button and
    // trigger it from our own UI.
    const control = new gl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true },
      fitBoundsOptions: {
        maxZoom: 15,
        // Keep the dot above the directions sheet, whatever its height at the time of the fix.
        get padding() {
          return mapPadding();
        },
        // not added to the one a flight left on the map (see fitPadding)
        absolutePadding: true,
      },
      trackUserLocation: true,
      showAccuracyCircle: true,
    });
    map.addControl(control, "bottom-right");
    // where the user is, for the search (search/pivot.ts)
    control.on("geolocate", ({ coords, timestamp }) => {
      notePosition([coords.longitude, coords.latitude], timestamp);
      setAccuracy(coords.accuracy);
      setDot(map.getContainer().querySelector(".maplibregl-user-location-dot"));
    });
    control.on("outofmaxbounds", () => setAccuracy(undefined));
    control.on("error", (error) => {
      if (error.code !== 1) return;
      // MapLibre still counts the denied watch. Reset it so a retry uses our high accuracy
      // options instead of accepting a ten-minute-old position with a zero timeout.
      map.removeControl(control);
      map.addControl(control, "bottom-right");
      setAccuracy("denied");
    });
    geolocate.current = control;
    return () => {
      map.removeControl(control);
      geolocate.current = null;
      setDot(null);
      setSnapshot(undefined);
      setAccuracy(undefined);
    };
  }, [map, navigating]);

  /** The fix at the tap, at most a minute old. */
  function inspectPosition() {
    const fix = lastPosition();
    if (fix && Date.now() - fix.at <= FIX_MAX_AGE_MS) {
      setSnapshot(fix.lngLat);
      return;
    }
    // Browsers may send no position while the device doesn't move (nav/gps.ts): ask for one.
    setSnapshot("locating");
    // A dialog closed in the meantime stays closed.
    const settle = (at: LngLat | "stale") => setSnapshot((now) => (now === "locating" ? at : now));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => settle([coords.longitude, coords.latitude]),
      () => settle("stale"),
      { enableHighAccuracy: true, maximumAge: FIX_MAX_AGE_MS, timeout: 10_000 },
    );
  }

  return (
    <div className={`map-controls${layersOpen ? " layers-open" : ""}`}>
      {dot && typeof accuracy === "number" && !selecting
        ? createPortal(
            <button
              type="button"
              className="location-dot-button"
              aria-label={t("myLocation")}
              aria-haspopup="dialog"
              onClick={(event) => {
                // Consume the tap before MapLibre picks a label or drops a pin underneath.
                event.stopPropagation();
                inspectPosition();
              }}
            />,
            dot,
          )
        : null}
      {snapshot ? <LocationDialog at={snapshot} onClose={() => setSnapshot(undefined)} /> : null}
      {accuracy === "denied" ? (
        <InLayerStack alert>
          <div className="radar-bar layer-legend">
            <span role="alert" style={{ flex: 1 }}>
              {t("locateDenied")}
            </span>
            <button
              type="button"
              className="icon-button small"
              aria-label={t("close")}
              onClick={() => setAccuracy(undefined)}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </InLayerStack>
      ) : null}
      {layersOpen ? (
        <LayersPanel onClose={closeLayers} tilted={tilted} onToggle3d={toggle3d} />
      ) : null}
      <button
        type="button"
        className={`map-button layers-button${layersOpen ? " active" : ""}`}
        title={t("layers")}
        aria-label={t("layers")}
        aria-expanded={layersOpen}
        onPointerEnter={onReachLayers}
        onFocus={onReachLayers}
        onClick={() => setLayersOpen((open) => !open)}
      >
        <Icon name="layers" />
      </button>
      <Compass />
      <button
        type="button"
        className="map-button zoom"
        title={t("zoomIn")}
        aria-label={t("zoomIn")}
        onClick={(e) => zoomBy(1, e)}
      >
        <Icon name="plus" />
      </button>
      <button
        type="button"
        className="map-button zoom"
        title={t("zoomOut")}
        aria-label={t("zoomOut")}
        onClick={(e) => zoomBy(-1, e)}
      >
        <Icon name="minus" />
      </button>
      {!navigating ? (
        <button
          type="button"
          className="map-button locate"
          title={t("locate")}
          aria-label={t("locate")}
          onClick={() => {
            geolocate.current?.trigger();
            // Panning also fires trackuserlocationend, but leaves the dot on the map.
            if (!map?.getContainer().querySelector(".maplibregl-user-location-dot"))
              setAccuracy(undefined);
          }}
        >
          <Icon name="locate" />
          {typeof accuracy === "number" && accuracy > GUIDANCE_MAX_ACCURACY_M ? (
            <span className="location-accuracy" role="status">
              ±{formatDistance(accuracy)}
            </span>
          ) : null}
        </button>
      ) : null}
      <button
        type="button"
        className={`map-button tilt${tilted ? " active" : ""}`}
        title={t("view3d")}
        aria-label={t("view3d")}
        aria-pressed={tilted}
        onClick={toggle3d}
      >
        <Icon name="cube" />
      </button>
      <button
        type="button"
        className={`map-button traffic${traffic.on ? " active" : ""}`}
        title={t("trafficLayer")}
        aria-label={t("trafficLayer")}
        aria-pressed={traffic.on}
        onClick={() => traffic.show(!traffic.on)}
      >
        <Icon name="traffic" />
      </button>
    </div>
  );
}

/** Only the compass needs to render on every frame of a turn during navigation. */
function Compass() {
  const map = useMap();
  const [bearing, setBearing] = useState(0);
  useEffect(() => {
    if (!map) return;
    const update = () => setBearing(map.getBearing());
    update();
    map.on("rotate", update);
    return () => {
      map.off("rotate", update);
    };
  }, [map]);
  return Math.abs(bearing) > 0.5 ? (
    <button
      type="button"
      className="map-button compass"
      title={t("resetNorth")}
      aria-label={t("resetNorth")}
      onClick={() => map?.easeTo({ bearing: 0, duration: 400 })}
    >
      <span className="compass-needle" style={{ transform: `rotate(${-bearing}deg)` }}>
        <Icon name="north" />
      </span>
    </button>
  ) : null;
}
