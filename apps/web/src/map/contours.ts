import type { Map as MapLibreMap } from "maplibre-gl";
import { gl } from "./gl.ts";
import { pmtilesTile, prepareDirectory } from "./pmtiles.ts";

/**
 * Contour lines computed in the browser from the terrain tiles (maplibre-contour, BSD-3).
 * Loaded on demand (~11 kB gzip) the first time the layer is switched on. The DEM tiles come
 * from the same PMTiles archive (and cache) as the hillshade.
 */

let loading: Promise<string> | undefined;

/** Resolves to the tile URL template of the contour vector tiles. */
export function loadContours(map: MapLibreMap): Promise<string> {
  loading ??= setup(map).catch((err: unknown) => {
    loading = undefined;
    throw err;
  });
  return loading;
}

async function setup(map: MapLibreMap): Promise<string> {
  // Overlap the index read with the module download. From z11 the generator uses
  // the DEM one zoom out (overzoom: 1), often in a different directory from hillshade.
  const zoom = map.getZoom();
  if (zoom >= 11) {
    void prepareDirectory(
      `${location.origin}/tiles/terrain.pmtiles`,
      map.getCenter().toArray(),
      zoom - 1,
    );
  }
  const { registerContours } = await import("./contourTiles.ts");
  const { template, restart } = registerContours(gl.addProtocol, pmtilesTile, gl.getWorkerCount());
  // iOS can silently discard workers while the page is hidden. Recover with
  // MapLibre when it detects this on returning to the foreground.
  gl.getGlobalDispatcher().on("workerscreate", restart);
  return template;
}
