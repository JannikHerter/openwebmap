import type * as MapLibre from "maplibre-gl";

/**
 * MapLibre (about 300 kB gzipped), loaded next to the app instead of before it: search,
 * panels and chips work while it downloads. `gl` is set before any map exists, so code that
 * has a map (markers, popups, controls) can use it; MapView waits for `loadGl()`.
 */
export let gl: typeof MapLibre;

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
  loading ??= Promise.all([
    import("maplibre-gl"),
    // MapLibre 6 loads its web worker from a separate file; Vite emits it, and MapLibre is
    // told where it is (its own URL detection breaks with bundling). Imported here, not
    // statically: the URL sits in MapLibre's chunk and would pull it into the first load.
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
  ]).then(
    ([m, worker]) => {
      m.setWorkerUrl(worker.default);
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
