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
 * One line at a time: the Stages of an answer are timed together, and their lookups
 * interleaved would need all their tiles decoded at once (more than the reader keeps: each
 * would be decoded again and again).
 */
export function groundHeights(terrain: TerrainHeight, valhalla: Valhalla): Heights {
  let queue: Promise<unknown> = Promise.resolve();
  const one = async (points: LatLon[], signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const out: Array<number | undefined> = [];
    for (const p of points) out.push(await terrain.at(p.lon, p.lat));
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
