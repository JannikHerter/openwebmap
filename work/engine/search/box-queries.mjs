// The holdout queries whose map and wanted place are both in a box: box-queries.mjs W,S,E,N OUT.jsonl
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [box, out] = process.argv.slice(2), [w, s, e, n] = box.split(",").map(Number);
const inside = (p) => +p.lon > w && +p.lon < e && +p.lat > s && +p.lat < n;
const lines = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").filter((l) => {
  const q = JSON.parse(l), at = q.expect?.place;
  return q.params.lon && inside(q.params) && (!at?.lon || inside(at));
});
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`${lines.length} queries`);
