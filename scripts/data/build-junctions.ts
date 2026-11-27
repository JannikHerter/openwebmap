/**
 * Junctions of the cycling and walking node networks (OSM `rcn_ref` / `rwn_ref` on nodes),
 * from ogr2ogr's GeoJSONSeq points. Writes:
 *   - tile features (one per network a node belongs to: `{ network: "cycling", ref: "12" }`)
 *   - one compact file per network for the app's "route by junction numbers" planner:
 *     `<out-dir>/junctions-cycling.json`, `junctions-hiking.json`: `[[lon, lat, "12"], …]`
 *     (5 decimals ≈ 1 m; a bike trip doesn't load the walking junctions)
 * Used by build-overlays.sh:
 *   node build-junctions.ts <in.geojsonl> <out-tiles.geojsonl> <out-dir>
 */
import { createReadStream, createWriteStream, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [input, tilesOut, jsonDir] = process.argv.slice(2);
if (!input || !tilesOut || !jsonDir) {
  console.error("usage: build-junctions.ts <in.geojsonl> <out-tiles.geojsonl> <out-dir>");
  process.exit(2);
}

/** "12", "012" or "A7"; not long texts some mappers put in by mistake. */
const REF = /^[0-9A-Za-z]{1,4}$/;
const round = (n: number) => Math.round(n * 1e5) / 1e5;

const out = createWriteStream(tilesOut);
const json: Record<"cycling" | "hiking", Array<[number, number, string]>> = {
  cycling: [],
  hiking: [],
};
const seen = new Set<string>();
for await (const line of createInterface({ input: createReadStream(input) })) {
  if (!line.trim()) continue;
  // GeoJSONSeq may start records with the RS character (RFC 8142)
  const text = line.startsWith(String.fromCharCode(0x1e)) ? line.slice(1) : line;
  const f = JSON.parse(text) as {
    geometry?: { type: string; coordinates: [number, number] };
    properties: Record<string, unknown>;
  };
  if (f.geometry?.type !== "Point") continue;
  const [lon, lat] = f.geometry.coordinates.map(round) as [number, number];
  for (const [network, key] of [
    ["cycling", "rcn_ref"],
    ["hiking", "rwn_ref"],
  ] as const) {
    const ref = String(f.properties[key] ?? "").trim();
    if (!REF.test(ref)) continue;
    // nodes on the borders are in the region's extract twice
    const id = `${network}:${ref}:${lon}:${lat}`;
    if (seen.has(id)) continue;
    seen.add(id);
    json[network].push([lon, lat, ref]);
    out.write(
      `${JSON.stringify({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: { network, ref },
      })}\n`,
    );
  }
}
out.end();
for (const network of ["cycling", "hiking"] as const) {
  // the served file is replaced at once, never half-written
  const file = join(jsonDir, `junctions-${network}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(json[network]));
  renameSync(`${file}.tmp`, file);
}
console.error(`junctions: ${json.cycling.length} cycling, ${json.hiking.length} hiking`);
