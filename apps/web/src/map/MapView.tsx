import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { buildStyle, carryOverOverlays } from "./style.ts";

const MapContext = createContext<MapLibreMap | null>(null);

/** The map instance, or null until the style has loaded. */
export function useMap(): MapLibreMap | null {
  return useContext(MapContext);
}

let protocolRegistered = false;

const DEFAULT_VIEW = { center: [8.6, 51.3] as [number, number], zoom: 5.6 };

function prefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function MapView({ children }: { children?: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);

  useEffect(() => {
    if (!container.current) return;
    if (!protocolRegistered) {
      const protocol = new Protocol();
      maplibregl.addProtocol("pmtiles", protocol.tile);
      protocolRegistered = true;
    }

    const instance = new maplibregl.Map({
      container: container.current,
      style: buildStyle(prefersDark()),
      ...DEFAULT_VIEW,
      // keeps "#map=zoom/lat/lon" in the URL so links and reloads keep the view
      hash: "map",
      attributionControl: { compact: true },
      maxPitch: 70,
      dragRotate: true,
      // Germany + Netherlands is all we have data for (for now)
      maxBounds: [
        [-5, 43],
        [24, 60],
      ],
    });
    instance.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    instance.once("load", () => setMap(instance));

    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onScheme = () => {
      instance.setStyle(buildStyle(media.matches), {
        transformStyle: (previous: StyleSpecification | undefined, next: StyleSpecification) =>
          carryOverOverlays(previous, next),
      });
      document.documentElement.dataset.theme = media.matches ? "dark" : "light";
    };
    media?.addEventListener("change", onScheme);

    return () => {
      media?.removeEventListener("change", onScheme);
      instance.remove();
      setMap(null);
    };
  }, []);

  return (
    <MapContext.Provider value={map}>
      <div ref={container} className="map" />
      {map ? children : null}
    </MapContext.Provider>
  );
}
