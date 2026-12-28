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
  /** Air quality measured at stations (national networks and EEA). */
  air: boolean;
  /** Weather warnings as areas (the national services). */
  warnings: boolean;
  /** The next days from a weather model, one of the two at a time (both are colours everywhere). */
  temperature: boolean;
  wind: boolean;
  /** Sun and shade on the streets (sky/SkyLayer.tsx), where the server has the tiles. */
  sky: boolean;
  /** Waymarked hiking and cycling routes (OSM route relations). */
  hiking: boolean;
  cycling: boolean;
  /** Indoor maps (rooms and corridors by level) at high zoom. */
  indoor: boolean;
  /** Public transport lines and stations (OSM route relations). */
  transit: boolean;
  /** Where open street-level photos exist (Panoramax and Wikimedia Commons). */
  streetPhotos: boolean;
  /** Roads whose speed limit on the map differs from the sign beside them. */
  speedSigns: boolean;
  /** The whole earth as a globe when zoomed out. */
  globe: boolean;
  /** Aerial photos of an earlier year (Netherlands only), 0 = the current ones. */
  imageryYear: number;
}

/** Years the Dutch aerial photo archive offers (apps/places HISTORIC_YEARS). */
export const IMAGERY_YEARS = [2016, 2018, 2020, 2022, 2024] as const;

const KEY = "map-layers";
export const DEFAULT_LAYERS: MapLayers = {
  base: "map",
  terrain: false,
  contours: false,
  radar: false,
  air: false,
  warnings: false,
  temperature: false,
  wind: false,
  sky: false,
  hiking: false,
  cycling: false,
  indoor: false,
  transit: false,
  streetPhotos: false,
  speedSigns: false,
  globe: false,
  imageryYear: 0,
};

function fromStored(stored: Partial<MapLayers>): MapLayers {
  return {
    base: stored.base === "satellite" ? "satellite" : "map",
    terrain: stored.terrain === true,
    contours: stored.contours === true,
    radar: stored.radar === true,
    air: stored.air === true,
    warnings: stored.warnings === true,
    temperature: stored.temperature === true,
    wind: stored.wind === true,
    sky: stored.sky === true,
    hiking: stored.hiking === true,
    cycling: stored.cycling === true,
    indoor: stored.indoor === true,
    transit: stored.transit === true,
    streetPhotos: stored.streetPhotos === true,
    speedSigns: stored.speedSigns === true,
    globe: stored.globe === true,
    imageryYear: IMAGERY_YEARS.includes(stored.imageryYear as never)
      ? (stored.imageryYear as number)
      : 0,
  };
}

/** Stored choice, tolerant of older/garbled values. */
export function readMapLayers(): MapLayers {
  return fromStored(readStored<Partial<MapLayers>>(KEY, {}));
}

export function useMapLayers(): [MapLayers, (change: Partial<MapLayers>) => void] {
  const [stored, setStored] = useStored<Partial<MapLayers>>(KEY, {});
  const layers = fromStored(stored);
  return [layers, (change) => setStored((prev) => ({ ...prev, ...change }))];
}
