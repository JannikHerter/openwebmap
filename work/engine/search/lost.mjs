// Queries that one report answers and another doesn't: node lost.mjs A.json[:engine] B.json[:engine] [at1|at5]
import { readFileSync } from "node:fs";
const load = (a) => { const [f, e = "pack"] = a.split(":"); return new Map(JSON.parse(readFileSync(f)).results.map((r) => [r.id, { ...r, r: r.engines[e] }])); };
const [a, b] = [load(process.argv[2]), load(process.argv[3])], k = process.argv[4] ?? "at5";
let lost = 0, won = 0;
for (const [id, x] of a) {
  const y = b.get(id); if (!y) continue;
  if (y.r[k] > x.r[k]) won++;
  if (x.r[k] > y.r[k]) { lost++; console.log(`${x.category} ${JSON.stringify(x.q)} wants ${x.expected}\n    has: ${y.r.top.slice(0, 3).map((t) => `${t.name ?? t.street} ${t.housenumber ?? ""} (${t.city})`).join("; ") || "nothing"}`); }
}
console.log({ lost, won });
