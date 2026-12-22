/**
 * Merges low-emission zones from OSM (osmium export) and NDW into one GeoJSON for the apps, with
 * a Brotli copy next to it (<out>.br) that the gateway sends to clients that take it.
 *   node scripts/data/build-lez.ts <osm.geojson> <ndw.json> <out.geojson>
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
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
const json = Buffer.from(JSON.stringify({ type: "FeatureCollection", features }));
const br = brotliCompressSync(json, {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
    [constants.BROTLI_PARAM_SIZE_HINT]: json.length,
  },
});
writeFileSync(`${outPath}.part`, json);
writeFileSync(`${outPath}.br.part`, br);
// The copy always belongs to the file next to it: the old one goes before the new file comes.
// Without a copy the gateway compresses the file itself.
rmSync(`${outPath}.br`, { force: true });
renameSync(`${outPath}.part`, outPath);
renameSync(`${outPath}.br.part`, `${outPath}.br`);
const by = (src: string) => features.filter((f) => f.properties.source === src).length;
console.log(`${features.length} zones (${by("osm")} from OSM, ${by("ndw")} from NDW) → ${outPath}`);
