// The 48 countries' pack with several limits against the server with the same data: variants.mjs SERVER name=PACK,name=PACK [SPOTS]
// Real places at random spots (from the server's own answers) are searched for as people do. Counted for both: is that very
// place among the first five? By country and by kind of question.
import { writeFileSync } from "node:fs";
const [server, list, spots = "2500"] = process.argv.slice(2);
const packs = list.split(",").map((p) => p.split("=")); // [name, url]
const [W, S, E, N] = [-24, 34.5, 45, 70];
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const get = async (base, path) => { try { const r = await fetch(base + path); return r.ok ? ((await r.json()).features ?? []) : null; } catch { return null; } };
const url = (p, path = "/api") => `${path}?${new URLSearchParams(p)}`;
const swap = (w) => { const c = [...w], k = Math.floor(c.length / 2); [c[k - 1], c[k]] = [c[k], c[k - 1]]; return c.join(""); };
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111.3);
const pool = async (n, items, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await f(items[i++]); })); };

const per = {}, questions = [], seen = new Set(), most = Math.ceil(+spots / 48) * 3;
// (asked side by side, but drawn in one order: the same questions in every run)
const drawn = Array.from({ length: +spots * 6 }, () => [(W + rnd() * (E - W)).toFixed(4), (S + rnd() * (N - S)).toFixed(4)]);
const around = [];
await pool(4, [...drawn.keys()], async (i) => { const [lon, lat] = drawn[i]; around[i] = (await get(server, url({ lon, lat, radius: 5, limit: 40 }, "/reverse"))) ?? []; });
for (const [i, [lon, lat]] of drawn.entries()) {
  const near = around[i];
  const named = near.find((f) => f.properties.name && f.properties.osm_id && f.properties.city && !seen.has(f.properties.osm_id));
  const cc = near[0]?.properties.countrycode; if (!cc || (per[cc] ?? 0) >= most) continue;
  per[cc] = (per[cc] ?? 0) + 1;
  const about = { lon: (+lon + 0.05).toFixed(3), lat: (+lat + 0.03).toFixed(3), zoom: 12 };
  const add = (kind, q, want, o) => questions.push({ cc, kind, q, want, path: url({ q, lang: "en", limit: 8, ...o }) });
  if (named) {
    const p = named.properties, want = { id: p.osm_type + p.osm_id, name: p.name, at: named.geometry.coordinates }; seen.add(p.osm_id);
    add("name near the map", p.name, want, about); add("name + town", `${p.name}, ${p.city}`, want);
    if ([...p.name].length > 4) { add("name + town, typo", `${swap(p.name)} ${p.city}`, want); add("half a name near the map", [...p.name].slice(0, Math.ceil([...p.name].length * 0.6)).join(""), want, about); }
  }
  const house = near.find((f) => f.properties.housenumber && f.properties.street && f.properties.city);
  if (house) {
    const p = house.properties, want = { house: p.housenumber, at: house.geometry.coordinates };
    add("address", `${p.street} ${p.housenumber}, ${p.city}`, want); add("number first", `${p.housenumber} ${p.street} ${p.city}`, want); add("address, typo", `${swap(p.street)} ${p.housenumber} ${p.city}`, want);
  }
  const town = near.find((f) => f.properties.city)?.properties.city;
  if (town && !seen.has(`${cc} ${town}`)) { seen.add(`${cc} ${town}`); add("a town from far away", town, { town, at: [+lon, +lat] }, { lon: 10, lat: 50, zoom: 5 }); }
}
const right = (f, w) => (w.id ? `${f.properties.osm_type}${f.properties.osm_id}` === w.id || (f.properties.name === w.name && km(f.geometry.coordinates, w.at) < 1) : w.house ? `${f.properties.housenumber}`.toLowerCase() === w.house.toLowerCase() && km(f.geometry.coordinates, w.at) < 0.3 : f.properties.name && km(f.geometry.coordinates, w.at) < 25);
const rows = Object.fromEntries(packs.map(([n]) => [n, { country: {}, kind: {} }])), lost = [];
await pool(4, questions, async (q) => {
  const a = await get(server, q.path), s = (a ?? []).slice(0, 5).some((f) => right(f, q.want));
  q.server = s; q.right = (a ?? []).find((f) => right(f, q.want))?.properties;
  for (const [name, pack] of packs) {
    const b = await get(pack, q.path), p = (b ?? []).slice(0, 5).some((f) => right(f, q.want));
    if (!a || !b) lost.push({ name, ...q, failed: !b ? "pack" : "server" });
    for (const [t, k] of [["country", q.cc], ["kind", q.kind]]) { const n = (rows[name][t][k] ??= [0, 0, 0, 0, 0]); n[0]++; if (s) n[1]++; if (p) n[2]++; if (p && !s) n[3]++; if (s && !p) n[4]++; }
    if (s && !p) lost.push({ name, ...q, said: a.slice(0, 3).map((f) => f.properties.name ?? f.properties.street), pack: b?.slice(0, 3).map((f) => f.properties.name ?? f.properties.street) });
  }
});
const pct = (a, n) => ((a * 100) / n).toFixed(1);
const kinds = Object.keys(rows[packs[0][0]].kind);
console.log(`| variant | all | won / lost | ${kinds.join(" | ")} |\n|---|---|---|${kinds.map(() => "---").join("|")}|`);
const total = (r) => Object.values(r.kind).reduce((a, b) => a.map((v, i) => v + b[i]));
const base = rows[packs[0][0]];
console.log(`| server | ${pct(total(base)[1], total(base)[0])} % | | ${kinds.map((k) => pct(base.kind[k][1], base.kind[k][0])).join(" | ")} |`);
for (const [name, r] of Object.entries(rows)) { const t = total(r); console.log(`| ${name} | ${pct(t[2], t[0])} % of ${t[0]} | ${t[3]} / ${t[4]} | ${kinds.map((k) => `${pct(r.kind[k][2], r.kind[k][0])} (${r.kind[k][3]}/${r.kind[k][4]})`).join(" | ")} |`); }
console.log(`\nfailed: ${lost.filter((l) => l.failed).length}`);
writeFileSync("variants.json", JSON.stringify({ rows, lost, questions }, null, 1));
// for the tool: the words of what the first variant loses though it is typed right; what the app loads for some of all
const correct = ["name + town", "address", "number first"];
writeFileSync("lost.txt", [...new Set(lost.filter((l) => l.name === packs[0][0] && correct.includes(l.kind)).map((l) => [l.q, ...l.want.at].join("\t")))].join("\n") + "\n");
const typed = questions.filter((q) => correct.includes(q.kind));
writeFileSync("typed.jsonl", typed.filter((_, i) => i % Math.ceil(typed.length / 300) === 0).map((q, i) => JSON.stringify({ id: String(i), category: "address", params: { q: q.q, lang: "en", lon: String(q.want.at[0] + 0.05), lat: String(q.want.at[1] + 0.03), zoom: "12" } })).join("\n") + "\n");
