import { useSyncExternalStore } from "react";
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
  /** Air quality measured at stations (UBA, IRCEL-CELINE). */
  air: boolean;
  /** Weather warnings as areas (the national services). */
  warnings: boolean;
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
  sky: false,
  hiking: false,
  cycling: false,
  indoor: false,
  transit: false,
  streetPhotos: false,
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
    sky: stored.sky === true,
    hiking: stored.hiking === true,
    cycling: stored.cycling === true,
    indoor: stored.indoor === true,
    transit: stored.transit === true,
    streetPhotos: stored.streetPhotos === true,
    globe: stored.globe === true,
    imageryYear: IMAGERY_YEARS.includes(stored.imageryYear as never)
      ? (stored.imageryYear as number)
      : 0,
  };
}

const names = Object.keys(DEFAULT_LAYERS) as (keyof MapLayers)[];

/** What is on, for a link: "satellite2018,contours,streetPhotos". Empty for the plain map. */
export function layerNames(layers: MapLayers): string {
  const base = layers.base === "satellite" ? `satellite${layers.imageryYear || ""}` : "";
  return [base, ...names.filter((name) => layers[name] === true)].filter(Boolean).join();
}

/** The layers a link names. One this version doesn't know is left out. */
export function layersNamed(text: string): MapLayers {
  const named = text.split(",");
  const [, year] = /(?:^|,)satellite(\d*)(?:,|$)/.exec(text) ?? [];
  return fromStored({
    ...Object.fromEntries(named.map((name) => [name, true])),
    base: year === undefined ? "map" : "satellite",
    imageryYear: Number(year),
  });
}

/*
 * Layers in the address: `#map=…&layers=satellite,contours`, next to the view, so every link copied
 * or shared has them and the server isn't told (the part behind "#" stays in the browser). Somebody
 * who opens such a link sees its layers for this visit. What they switch then is for this visit
 * too: their own choice stays stored as it was.
 */
let visiting: MapLayers | undefined;
const listeners = new Set<() => void>();
function visit(layers: MapLayers | undefined) {
  visiting = layers;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function openLink() {
  const linked = new URLSearchParams(location.hash.slice(1)).get("layers");
  if (linked === null) return;
  const layers = layersNamed(linked);
  // a reload of the own map, or a link that shows the same: no visit
  const own = layerNames(fromStored(readStored<Partial<MapLayers>>(KEY, {})));
  visit(layerNames(layers) === own ? undefined : layers);
}
openLink();

/** Writes them into the address. */
export function linkLayers(layers: string) {
  const parts = location.hash.slice(1).split("&");
  const hash = parts.filter((part) => part && !part.startsWith("layers="));
  if (layers) hash.push(`layers=${layers}`);
  const next = hash.length ? `#${hash.join("&")}` : "";
  if (next !== location.hash)
    history.replaceState(history.state, "", location.pathname + location.search + next);
}

window.addEventListener("popstate", (event) => {
  // a link pasted into this tab has no state yet. Back and forward bring an entry's old layers
  if (!event.state) openLink();
  linkLayers(layerNames(readMapLayers()));
});

/** Stored choice (or the link's), tolerant of older/garbled values. */
export function readMapLayers(): MapLayers {
  return visiting ?? fromStored(readStored<Partial<MapLayers>>(KEY, {}));
}

export function useMapLayers(): [MapLayers, (change: Partial<MapLayers>) => void] {
  const [stored, setStored] = useStored<Partial<MapLayers>>(KEY, {});
  const linked = useSyncExternalStore(subscribe, () => visiting);
  return [
    linked ?? fromStored(stored),
    (change) =>
      visiting ? visit({ ...visiting, ...change }) : setStored((prev) => ({ ...prev, ...change })),
  ];
}

/** Ends the visit with a link's layers, or undefined where there is none. */
export function useOwnLayers(): (() => void) | undefined {
  return useSyncExternalStore(subscribe, () => visiting) && (() => visit(undefined));
}
