// Pairs of searches in the same town for run.mjs, from the holdout's questions: node pairs.mjs QUESTIONS.jsonl COUNT > pairs.json
// The first question gives the map; the second one is the nearest other one within 15 km. Typed ones only: no prefixes, no slips.
import { readFileSync } from "node:fs";
const all = readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
console.error(Object.entries(Object.groupBy(all, (q) => q.category)).map(([k, v]) => `${k} ${v.length}`).join(", "));
const typed = all.filter((q) => q.path === "/api" && q.params.lon && !/prefix|typo|tag|reverse/.test(q.category) && q.params.q.length >= 4);
const km = (a, b) => Math.hypot((a.params.lat - b.params.lat) * 111, (a.params.lon - b.params.lon) * 111 * Math.cos((a.params.lat * Math.PI) / 180));
const pairs = [], step = 7; // (a prime step: all categories and countries)
for (let i = 0; i < typed.length * step && pairs.length < Number(process.argv[3]); i += step * 5) {
  const q = typed[i % typed.length];
  const next = typed.filter((o) => o.params.q !== q.params.q).map((o) => [km(q, o), o]).sort((a, b) => a[0] - b[0])[0];
  if (next[0] > 15) continue;
  // (the app adds 2 to the map's zoom)
  pairs.push({ lang: q.params.lang === "default" ? "de" : q.params.lang, zoom: Math.max(5, Number(q.params.zoom ?? 14) - 2), lat: Number(q.params.lat), lon: Number(q.params.lon), category: q.category, country: q.country, q: [q.params.q, next[1].params.q] });
}
console.log(JSON.stringify(pairs));
