// The queries of some sets asked in a box and about a place in it.
//   node box-set.mjs W,S,E,N OUT.jsonl SET.jsonl …
import { readFileSync, writeFileSync } from "node:fs";
const [box, out, ...sets] = process.argv.slice(2);
const [w, s, e, n] = box.split(",").map(Number);
const inside = (p) => p && +p.lon > w && +p.lon < e && +p.lat > s && +p.lat < n;
const kept = [];
const count = {};
for (const f of sets)
  for (const l of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    const q = JSON.parse(l);
    if (!inside(q.params)) continue;
    // (an expected place, or a list of them, or only a kind near the point)
    const places = [q.expect?.place, ...(q.expect?.places ?? [])].filter(Boolean);
    if (places.length && !places.some(inside)) continue;
    q.id = `${f.match(/holdout\d/)?.[0] ?? ""}-${q.id}`;
    count[q.category] = (count[q.category] ?? 0) + 1;
    kept.push(JSON.stringify(q));
  }
writeFileSync(out, `${kept.join("\n")}\n`);
console.log(kept.length, count);
