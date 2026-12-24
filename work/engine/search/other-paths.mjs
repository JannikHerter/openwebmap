// The sample's points asked on the paths the query sets don't have. Writes a set for diff.ts.
import { readFileSync, writeFileSync } from "node:fs";
const dir = import.meta.dirname;
const rows = ["sample2", "sample3"].flatMap((f) =>
  readFileSync(`${dir}/${f}.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
);
const out = [];
const add = (id, path, params) => out.push(JSON.stringify({ id, category: path, path, params }));
const brands = ["rewe", "albert heijn", "mcdonald's", "aldi", "shell", "ikea"];
rows.filter((r) => r.params.lon).forEach((r, i) => {
  const { lon, lat } = r.params;
  add(`steps${i}`, "/reverse", { lon, lat, osm_tag: ["amenity:cafe", "shop:supermarket", "amenity:fuel"][i % 3], limit: "20", radius: "0.5", radius_steps: "2,8,30", min_results: "10" });
  add(`rev${i}`, "/reverse", { lon, lat, limit: "5", radius: String([0.05, 1, 5][i % 3]) });
  add(`brand${i}`, "/brand", { q: brands[i % 6], lon, lat });
  add(`inside${i}`, "/inside", { lon, lat });
});
writeFileSync(`${dir}/other-paths.jsonl`, `${out.join("\n")}\n`);
console.log(out.length, "requests");
