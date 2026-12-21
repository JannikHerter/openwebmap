/**
 * Smaller, overlapping copies of the junction planner's files. Can also be run on an
 * existing pair, without rebuilding the overlays (see docs/data-sources/map-layers.md).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { distanceLonLatM } from "../../packages/shared/src/geo.ts";

type Junction = [lon: number, lat: number, ref: string];

// From the middle of a half-degree cell to any corner in our region is <35 km.
// Add the first number's 30 km. Both clients check the actual distance at every step.
const RADIUS_M = 65_000;

export function writeJunctionTiles(tiles: string, bbox: string, out = join(tiles, "junctions")) {
  const bounds = bbox.split(",").map(Number);
  if (bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new Error("Invalid tiles bbox");
  const [west, south, east, north] = bounds as [number, number, number, number];
  mkdirSync(out, { recursive: true });
  for (const network of ["cycling", "hiking"]) {
    const all: Junction[] = JSON.parse(
      readFileSync(join(tiles, `junctions-${network}.json`), "utf8"),
    );
    for (let y = Math.floor(south * 2); y <= Math.floor(north * 2); y++) {
      const lat = (y + 0.5) / 2;
      // One degree of latitude is over 110 km. Keep the original order, including ties.
      const band = all.filter((p) => Math.abs(p[1] - lat) <= RADIUS_M / 110_000);
      for (let x = Math.floor(west * 2); x <= Math.floor(east * 2); x++) {
        const lon = (x + 0.5) / 2;
        const junctions = band.filter((p) => distanceLonLatM(lon, lat, p[0], p[1]) <= RADIUS_M);
        // Replace even a now-empty cell. A single response is a complete snapshot.
        const tile = `${network}-${x}-${y}`;
        const file = join(out, `${tile}.json`);
        writeFileSync(`${file}.tmp`, JSON.stringify({ tile, radiusM: RADIUS_M, junctions }));
        renameSync(`${file}.tmp`, file);
      }
    }
  }
}

if (import.meta.main) {
  const [tiles, bbox] = process.argv.slice(2);
  if (!tiles || !bbox) {
    console.error("usage: junction-tiles.ts <tiles-dir> <west,south,east,north>");
    process.exit(2);
  }
  writeJunctionTiles(tiles, bbox);
}
