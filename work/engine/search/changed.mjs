// Every answer that differs between the engines `before` and `after` of some reports, and the latency of both:
// node changed.mjs REPORT.json…
import { readFileSync } from "node:fs";
const all = process.argv.slice(2).flatMap((f) => JSON.parse(readFileSync(f)).results);
const name = (t) => [t.name ?? t.street, t.housenumber, t.city, t.osm].filter(Boolean).join(" ");
const list = (r) => r.top.slice(0, 5).map(name);
const at = (v, p) => v[Math.min(v.length - 1, Math.floor(v.length * p))].toFixed(1);
let changed = 0;
const count = { "right first": [0, 0], "right in the first five": [0, 0] };
for (const x of all) {
  const { before: a, after: b } = x.engines;
  for (const [k, key] of [["at1", "right first"], ["at5", "right in the first five"]]) {
    if (b[k] > a[k]) count[key][0]++;
    if (b[k] < a[k]) count[key][1]++;
  }
  if (JSON.stringify(list(a)) === JSON.stringify(list(b))) continue;
  changed++;
  console.log(`${x.category} ${JSON.stringify(x.q)} wants ${x.expected}: rank ${a.rank} -> ${b.rank}`);
  console.log(`    before: ${list(a).join("; ") || "nothing"}\n    after:  ${list(b).join("; ") || "nothing"}`);
}
console.log(`${changed} of ${all.length} answers differ in the first five`);
for (const [k, [won, lost]] of Object.entries(count)) console.log(`${k}: ${won} won, ${lost} lost`);
for (const group of ["all", "typo", "address", "full_name"]) {
  for (const e of ["before", "after"]) {
    const ms = all.filter((x) => group === "all" || x.category === group).map((x) => x.engines[e].ms).sort((p, q) => p - q);
    console.log(`${group.padEnd(10)} ${e.padEnd(7)} ms p50 ${at(ms, 0.5)} p95 ${at(ms, 0.95)} p99 ${at(ms, 0.99)} max ${at(ms, 1)}`);
  }
}
