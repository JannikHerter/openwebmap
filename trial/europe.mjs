// The 48 countries' pack against the server with the same data: europe.mjs SERVER PACK [SPOTS]
// Real places at random spots (from the server's own answers) are searched for as people do. Counted for both: is that very
// place among the first five? By country and by kind of question.
import { writeFileSync } from "node:fs";
const [server, pack, spots = "2500"] = process.argv.slice(2);
const [W, S, E, N] = [-24, 34.5, 45, 70];
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const get = async (base, path) => { try { const r = await fetch(base + path); return r.ok ? ((await r.json()).features ?? []) : null; } catch { return null; } };
const url = (p, path = "/api") => `${path}?${new URLSearchParams(p)}`;
const swap = (w) => { const c = [...w], k = Math.floor(c.length / 2); [c[k - 1], c[k]] = [c[k], c[k - 1]]; return c.join(""); };
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 111.3);
const pool = async (n, items, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await f(items[i++]); })); };

const WORDS = ["burg", "schloss", "castle", "kasteel", "strand", "zoo", "museum", "krankenhaus", "hospital", "kino", "bakery", "supermarkt", "hafen", "rathaus", "station", "stazione", "airport", "farmacia", "hotel", "school", "parking", "church", "playground", "toilets"];
const per = {}, questions = [], seen = new Set(), most = Math.ceil(+spots / 48) * 3;
await pool(4, Array.from({ length: +spots * 6 }, () => [(W + rnd() * (E - W)).toFixed(4), (S + rnd() * (N - S)).toFixed(4)]), async ([lon, lat]) => {
  const near = (await get(server, url({ lon, lat, radius: 5, limit: 40 }, "/reverse"))) ?? [];
  const named = near.find((f) => f.properties.name && f.properties.osm_id && f.properties.city && !seen.has(f.properties.osm_id));
  const cc = near[0]?.properties.countrycode; if (!cc || (per[cc] ?? 0) >= most) return;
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
  // main's rules of 29 and 30 December. What the server has first counts as right: only the pack is measured here
  const as = async (kind, q, o) => { const path = url({ q, lang: "en", limit: 8, ...o }), [f] = (await get(server, path)) ?? []; if (f) kind += km(f.geometry.coordinates, [+lon, +lat]) < 50 ? ", found within 50 km" : ", found far away"; if (f) questions.push({ cc, kind, q, path, want: { id: f.properties.osm_type + f.properties.osm_id, name: f.properties.name, at: f.geometry.coordinates } }); };
  for (const q of [WORDS[Math.floor(rnd() * WORDS.length)], WORDS[Math.floor(rnd() * WORDS.length)]]) await as("as the server: word for a kind of place", q, about);
  if (town && !seen.has(`${cc} ${town}`)) { await as("as the server: sight with its town", `castle of ${town}`, about); await as("as the server: sight with its town", `${town} tv tower`, about); }
  const county = near.find((f) => f.properties.county)?.properties.county;
  if (county && !seen.has(`${cc} county ${county}`)) { seen.add(`${cc} county ${county}`); await as("as the server: county", county, about); }
  if (town && !seen.has(`${cc} ${town}`)) { seen.add(`${cc} ${town}`); add("a town from far away", town, { town, at: [+lon, +lat] }, { lon: 10, lat: 50, zoom: 5 }); }
});
const right = (f, w) => (w.id ? `${f.properties.osm_type}${f.properties.osm_id}` === w.id || (f.properties.name === w.name && km(f.geometry.coordinates, w.at) < 1) : w.house ? `${f.properties.housenumber}`.toLowerCase() === w.house.toLowerCase() && km(f.geometry.coordinates, w.at) < 0.3 : f.properties.name && km(f.geometry.coordinates, w.at) < 25);
// only the questions, each with whether the server has it among the first five: for trials without a server
if (pack === "questions") {
  await pool(4, questions, async (q) => { const a = await get(server, q.path); q.server = (a ?? []).slice(0, 5).some((f) => right(f, q.want)); });
  writeFileSync("questions.ndjson", questions.map((q) => JSON.stringify(q)).join("\n") + "\n"); console.log(questions.length, "questions"); process.exit(0);
}
const rows = { country: {}, kind: {} }, lost = [];
await pool(4, questions, async (q) => {
  const [a, b] = await Promise.all([get(server, q.path), get(pack, q.path)]);
  if (!a || !b) lost.push({ ...q, failed: !b ? "pack" : "server" });
  const [s, p] = [a, b].map((l) => (l ?? []).slice(0, 5).some((f) => right(f, q.want)));
  for (const [t, k] of [["country", q.cc], ["kind", q.kind]]) { const n = (rows[t][k] ??= [0, 0, 0, 0, 0]); n[0]++; if (s) n[1]++; if (p) n[2]++; if (p && !s) n[3]++; if (s && !p) n[4]++; }
  if (s && !p) lost.push({ ...q, server: a.slice(0, 3).map((f) => f.properties.name ?? f.properties.street), pack: b?.slice(0, 3).map((f) => f.properties.name ?? f.properties.street) });
});
const pct = (a, n) => ((a * 100) / n).toFixed(1);
for (const [t, r] of Object.entries(rows)) {
  console.log(`\n| ${t} | questions | server: among the first five | pack | won | lost |\n|---|---:|---:|---:|---:|---:|`);
  for (const [k, n] of Object.entries(r).sort((a, b) => (b[1][4] - b[1][3]) / b[1][0] - (a[1][4] - a[1][3]) / a[1][0])) console.log(`| ${k} | ${n[0]} | ${pct(n[1], n[0])} % | ${pct(n[2], n[0])} % | ${n[3]} | ${n[4]} |`);
}
const all = Object.values(rows.kind).reduce((a, b) => a.map((v, i) => v + b[i]));
console.log(`\nall: ${all[0]} questions, server ${pct(all[1], all[0])} %, pack ${pct(all[2], all[0])} %, won ${all[3]}, lost ${all[4]}; failed: ${lost.filter((l) => l.failed).length}`);
for (const l of lost.filter((l) => !l.failed).slice(0, 60)) console.log(`- ${l.cc}, ${l.kind}: "${l.q}": server ${l.server?.join(" | ")}; pack ${l.pack?.join(" | ") || "nothing"}`);
writeFileSync("europe.json", JSON.stringify({ rows, lost }, null, 1));
// for the cost of typing: some of every kind that is asked near a map, all over Europe
const some = {};
for (const q of questions.filter((q) => / near the map|word for a kind|^address$/.test(q.kind))) (some[q.kind] ??= []).push(q);
const typed = Object.entries(some).flatMap(([kind, l]) => l.filter((_, i) => i % Math.ceil(l.length / 30) === 0).map((q, i) => ({ id: `${kind}-${i}`, category: "full_name", params: Object.fromEntries([...new URLSearchParams(q.path.split("?")[1])].map(([k, v]) => [k, [v]])) })));
writeFileSync("typed.jsonl", typed.map((t) => JSON.stringify(t)).join("\n") + "\n");
