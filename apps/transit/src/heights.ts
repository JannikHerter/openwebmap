import type { TerrainHeight } from "@openwebmap/shared/terrain";
import type { LatLon } from "./geo.ts";
import type { Heights } from "./hikes.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * Ground heights for the hiking Stages (hikes.ts): from the terrain archive the map's relief
 * comes from (data/tiles/terrain.pmtiles, the places service's weather card reads it too),
 * Valhalla's `/height` for the points it has none for. The serve host keeps no elevation tiles
 * for Valhalla (ADR 0017): there `/height` answers null everywhere, and the terrain is the
 * only source.
 *
 * Keep one line at a time even for concurrent callers. Interleaving the lookups could
 * evict tiles still needed by another line and force the reader to decode them again.
 */
export function groundHeights(terrain: TerrainHeight, valhalla: Valhalla): Heights {
  let queue: Promise<unknown> = Promise.resolve();
  const one = async (points: LatLon[], signal?: AbortSignal) => {
    signal?.throwIfAborted();
    // A tile decodes from its north edge down to the requested row. Ask for the
    // southernmost point first so each tile needs only one pass. Keep the line's order
    // for the fallback and for measuring ascent and descent.
    const out: Array<number | undefined> = [];
    for (const [i, p] of [...points.entries()].sort(([, a], [, b]) => a.lat - b.lat)) {
      signal?.throwIfAborted();
      out[i] = await terrain.at(p.lon, p.lat);
    }
    const missing = points.filter((_, i) => out[i] === undefined);
    if (missing.length) {
      const more = await valhalla.heights(missing, signal);
      let k = 0;
      for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = more[k++];
    }
    return out;
  };
  return (points, signal) => {
    const run = queue.then(() => one(points, signal));
    queue = run.catch(() => undefined);
    return run;
  };
}
