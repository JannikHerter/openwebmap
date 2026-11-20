/**
 * Merges low-emission zones from OSM (osmium export) and NDW into one GeoJSON for the web app.
 *   node scripts/data/build-lez.ts <osm.geojson> <ndw.json> <out.geojson>
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fromNdw, fromOsm, type LezFeature } from "../../packages/shared/src/lez.ts";

const [osmPath, ndwPath, outPath] = process.argv.slice(2);
if (!osmPath || !ndwPath || !outPath) {
  console.error("usage: build-lez.ts <osm.geojson> <ndw.json> <out.geojson>");
  process.exit(1);
}
type Fc = { features?: unknown[] };
const osm = (JSON.parse(readFileSync(osmPath, "utf8")) as Fc).features ?? [];
const ndw = (JSON.parse(readFileSync(ndwPath, "utf8")) as Fc).features ?? [];
const features: LezFeature[] = [
  ...osm.map((f) => fromOsm(f as Parameters<typeof fromOsm>[0])),
  ...ndw.map((f) => fromNdw(f as Parameters<typeof fromNdw>[0])),
].filter((f): f is LezFeature => !!f);
writeFileSync(`${outPath}.part`, JSON.stringify({ type: "FeatureCollection", features }));
renameSync(`${outPath}.part`, outPath);
const by = (src: string) => features.filter((f) => f.properties.source === src).length;
console.log(`${features.length} zones (${by("osm")} from OSM, ${by("ndw")} from NDW) → ${outPath}`);
