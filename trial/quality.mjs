// how often the right answer is among the first five, by kind of question: quality.mjs QUESTIONS DEFAULT-ANSWERS ANSWERS...
import { readFileSync } from "node:fs";
const lines = (f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)), all = lines(process.argv[2]);
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111.3);
const right = (r, w) => (w.id ? r.osm === w.id || (r.name === w.name && km([r.lon, r.lat], w.at) < 1) : w.house ? `${r.housenumber}`.toLowerCase() === w.house.toLowerCase() && km([r.lon, r.lat], w.at) < 0.3 : r.name && km([r.lon, r.lat], w.at) < 25);
const score = (f) => { const n = {}; for (const a of lines(f)) { const q = all[parseInt(a.id)], k = q.kind + (a.id.endsWith("typing") ? ", half typed" : ""); (n[k] ??= new Map()).set(a.id, (a.results ?? []).slice(0, 5).some((r) => right(r, q.want))); } return n; };
const base = score(process.argv[3]);
for (const [k, m] of Object.entries(base)) console.log(k.padEnd(62), m.size, `${((100 * [...m.values()].filter(Boolean).length) / m.size).toFixed(1)} %`);
for (const f of process.argv.slice(4)) { const n = score(f); console.log(`${f}:`, Object.entries(n).map(([k, m]) => { let won = 0, lost = 0; for (const [id, ok] of m) { const b = base[k].get(id); if (ok && !b) won++; if (!ok && b) lost++; } return won || lost ? `${k} +${won} -${lost}` : ""; }).filter(Boolean).join("; ") || "the same"); }
