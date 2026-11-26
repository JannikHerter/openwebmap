import type * as MapLibre from "maplibre-gl";

/**
 * MapLibre (about 300 kB gzipped), loaded next to the app instead of before it: search,
 * panels and chips work while it downloads. `gl` is set before any map exists, so code that
 * has a map (markers, popups, controls) can use it; MapView waits for `loadGl()`.
 */
export let gl: typeof MapLibre;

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
