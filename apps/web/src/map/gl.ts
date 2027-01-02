import type * as MapLibre from "./maplibre-gl.ts";
// Vite bundles MapLibre's worker and the traffic decoder into one file. MapLibre's own URL
// detection breaks with bundling.
import workerUrl from "./maplibre-gl-worker.ts?worker&url";

/**
 * MapLibre (about 300 kB gzipped), loaded next to the app instead of before it: search,
 * panels and chips work while it downloads. `gl` is set before any map exists, so code that
 * has a map (markers, popups, controls) can use it; MapView waits for `loadGl()`.
 */
export let gl: typeof MapLibre;

/** Create a map after loadGl() has finished. */
export function createMap(options: MapLibre.MapOptions): MapLibre.Map {
  const map = new gl.Map(options);
  // MapLibre 6.19 follows a mouse drag on the document but ends it only on a mouseup
  // in the canvas container. Keep the release there even over a panel. Capture on the
  // pressed element so a click on a marker still reaches that marker.
  map.getCanvasContainer().addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || (e.button !== 0 && e.button !== 2)) return;
    if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
  });
  return map;
}

/**
 * Workers that lay out the map's tiles. MapLibre 6 uses one outside Safari, so every tile
 * waits for the one before it: measured in Zen on 12 cores, ten views took 18.5 s with one
 * worker, 10.6 s with four, 9.7 s with six. Half the cores, at most four: the page and the
 * graphics (on the CPU, for the lite map) need the rest, and each worker holds the style.
 */
export function mapWorkerCount(cores: number | undefined): number {
  return Math.min(4, Math.max(1, Math.floor((cores || 2) / 2)));
}

let loading: Promise<typeof MapLibre> | undefined;

export function loadGl(): Promise<typeof MapLibre> {
  loading ??= import("./maplibre-gl.ts").then(
    (m) => {
      m.setWorkerUrl(workerUrl);
      m.setWorkerCount(mapWorkerCount(navigator.hardwareConcurrency));
      gl = m;
      return m;
    },
    (err: unknown) => {
      loading = undefined;
      throw err;
    },
  );
  return loading;
}

export const glLoaded = () => gl !== undefined;
