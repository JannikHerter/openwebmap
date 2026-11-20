import * as maplibregl from "maplibre-gl";
import { pmtilesArchive } from "./pmtiles.ts";

/**
 * Contour lines computed in the browser from the terrain tiles (maplibre-contour, BSD-3).
 * Loaded on demand (~11 kB gzip) the first time the layer is switched on. The DEM tiles come
 * from the same PMTiles archive (and cache) as the hillshade.
 */

let loading: Promise<string> | undefined;

/** Resolves to the tile URL template of the contour vector tiles. */
export function loadContours(): Promise<string> {
  loading ??= setup().catch((err: unknown) => {
    loading = undefined;
    throw err;
  });
  return loading;
}

/** Contour interval [minor, major] in metres per zoom. */
const THRESHOLDS: Record<number, [number, number]> = {
  11: [50, 250],
  12: [20, 100],
  13: [10, 50],
  14: [5, 25],
  15: [5, 25],
};

async function setup(): Promise<string> {
  const { default: mlcontour } = await import("maplibre-contour");
  const archiveUrl = `${window.location.origin}/tiles/terrain.pmtiles`;
  const archive = pmtilesArchive(archiveUrl);
  const pattern = "owm-dem/{z}/{x}/{y}";
  const options = { encoding: "terrarium" as const, maxzoom: 12, timeoutMs: 15_000 };
  const source = new mlcontour.DemSource({ url: pattern, worker: false, ...options });
  // Read DEM tiles straight from the PMTiles archive instead of fetching a ZXY URL
  source.manager = new mlcontour.LocalDemManager({
    demUrlPattern: pattern,
    cacheSize: 100,
    ...options,
    getTile: async (url, abort) => {
      const [z, x, y] = url.split("/").slice(-3).map(Number);
      const tile = await archive.getZxy(z ?? 0, x ?? 0, y ?? 0, abort.signal);
      if (!tile) throw new Error(`no terrain tile ${url}`);
      return { data: new Blob([tile.data], { type: "image/webp" }) };
    },
  });
  source.setupMaplibre(maplibregl);
  return source.contourProtocolUrl({
    thresholds: THRESHOLDS,
    elevationKey: "ele",
    levelKey: "level",
    contourLayer: "contours",
    overzoom: 1,
  });
}
