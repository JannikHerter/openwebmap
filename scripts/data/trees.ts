/**
 * The mapped trees from OSM (docs/data-sources/trees.md). Used by build-overlays.sh:
 *
 *   osmium cat -f opl … | node trees.ts <out dir>
 *
 * writes trees.geojsonl (`natural=tree`) and rows.geojsonl (`natural=tree_row`) for tippecanoe.
 * Only what somebody mapped: a row stays a row, because nobody said how many trees it has, and a
 * crown gets a size only from `diameter_crown`. Needs the node locations on the ways
 * (`locations_on_ways=true`).
 */
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { lines } from "./lines.ts";
import { parseOplTags } from "./transit-lines.ts";

/** Wider crowns than this are typing errors (centimetres, the trunk's circumference). */
const WIDEST_M = 40;

/** `diameter_crown` in metres; undefined for what is no plain number of metres. */
export function crownM(tag: string | undefined): number | undefined {
  const m = /^(\d+(?:[.,]\d+)?)\s*m?$/.exec(tag?.trim() ?? "");
  const metres = Number(m?.[1]?.replace(",", "."));
  return metres > 0 && metres <= WIDEST_M ? metres : undefined;
}

/**
 * The feature of one OPL line, undefined for anything else. `r` is the crown's radius in metres of
 * the Mercator map (at 60° north everything is drawn twice as large as at the equator), in steps
 * of half a metre: so the map needs one expression for all latitudes.
 */
export function treeOf(line: string) {
  const field = (name: string) => {
    const at = line.indexOf(` ${name}`);
    return at < 0 ? "" : line.slice(at + 2).split(" ", 1)[0];
  };
  const tags = parseOplTags(field("T") ?? "");
  if (line[0] === "n" && tags.natural === "tree") {
    const [x, y] = [field("x"), field("y")];
    if (!x || !y) return undefined;
    const at = [Number(x), Number(y)] as const;
    const crown = crownM(tags.diameter_crown);
    const r = crown && Math.max(1, Math.round(crown / Math.cos((at[1] * Math.PI) / 180))) / 2;
    return feature("trees", "Point", at, r ? { r } : {});
  }
  if (line[0] === "w" && tags.natural === "tree_row") {
    // (nodes the extract lacks have no place)
    const points = [...(field("N") ?? "").matchAll(/x(-?[\d.]+)y(-?[\d.]+)/g)];
    const at = points.map((p) => [Number(p[1]), Number(p[2])] as const);
    return at.length > 1 ? feature("rows", "LineString", at, {}) : undefined;
  }
  return undefined;
}

const feature = (
  layer: "trees" | "rows",
  type: "Point" | "LineString",
  coordinates: readonly unknown[],
  properties: { r?: number },
) => ({ layer, geojson: { type: "Feature", geometry: { type, coordinates }, properties } });

if (import.meta.main) {
  const dir = process.argv[2] ?? ".";
  const out = {
    trees: createWriteStream(join(dir, "trees.geojsonl")),
    rows: createWriteStream(join(dir, "rows.geojsonl")),
  };
  const count = { trees: 0, rows: 0, crowns: 0 };
  for await (const line of lines(process.stdin)) {
    const tree = treeOf(line);
    if (!tree) continue;
    count[tree.layer]++;
    if (tree.geojson.properties.r) count.crowns++;
    const file = out[tree.layer];
    if (!file.write(`${JSON.stringify(tree.geojson)}\n`)) await once(file, "drain");
  }
  for (const file of Object.values(out)) {
    file.end();
    await finished(file);
  }
  console.log(`${count.trees} trees (${count.crowns} with a crown), ${count.rows} tree rows`);
}
