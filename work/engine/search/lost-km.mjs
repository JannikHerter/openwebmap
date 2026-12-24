// How far from the map the places are that the server finds in the first five and a pack doesn't: lost-km.mjs NAME [BASE]
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [name, base = "all"] = process.argv.slice(2);
const q = new Map(readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((x) => [x.id, x]));
const load = (f, e) => new Map(JSON.parse(readFileSync(f)).results.map((r) => [r.id, { ...r, r: r.engines[e] }]));
const rows = [];
for (const k of [2, 3]) {
  const a = load(`${S}/${base}${k}-report.json`, "server"), b = load(`${S}/${name}${k}-report.json`, "pack");
  for (const [id, x] of a) {
    const y = b.get(id), w = q.get(id);
    if (!y || !w || !x.r.at5 || y.r.at5) continue;
    if (!w.expect.place) continue; // (reverse)
    const c = w.expect.place, p= { lon: +w.params.lon, lat: +w.params.lat };
    const km = Math.hypot((c.lon - p.lon) * Math.cos((p.lat * Math.PI) / 180), c.lat - p.lat) * 111.2;
    rows.push([km, w.params.zoom, x.category, x.q]);
  }
}
rows.sort((a, b) => a[0] - b[0]);
for (const r of rows) console.log(r[0].toFixed(1).padStart(7), "z" + r[1], r[2], r[3]);
