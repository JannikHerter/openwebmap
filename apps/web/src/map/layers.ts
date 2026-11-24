import { readStored, useStored } from "../lib/storage.ts";
import type { BaseLayer } from "./style.ts";

/** What the layer picker shows; remembered on this device. */
export interface MapLayers {
  base: BaseLayer;
  /** Hillshade (+ 3D relief while tilted). */
  terrain: boolean;
  contours: boolean;
  /** Rain radar overlay (DWD). */
  radar: boolean;
}

const KEY = "map-layers";
export const DEFAULT_LAYERS: MapLayers = {
  base: "map",
  terrain: false,
  contours: false,
  radar: false,
};

/** Stored choice, tolerant of older/garbled values. */
export function readMapLayers(): MapLayers {
  const stored = readStored<Partial<MapLayers>>(KEY, {});
  return {
    base: stored.base === "satellite" ? "satellite" : "map",
    terrain: stored.terrain === true,
    contours: stored.contours === true,
    radar: stored.radar === true,
  };
}

export function useMapLayers(): [MapLayers, (change: Partial<MapLayers>) => void] {
  const [stored, setStored] = useStored<Partial<MapLayers>>(KEY, {});
  const layers: MapLayers = {
    base: stored.base === "satellite" ? "satellite" : "map",
    terrain: stored.terrain === true,
    contours: stored.contours === true,
    radar: stored.radar === true,
  };
  return [layers, (change) => setStored((prev) => ({ ...prev, ...change }))];
}
