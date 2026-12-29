// The word for a kind of place ("burg", "kino") on the pack next to the server: node kinds.mjs SERVER PACK WORDS. Writes kinds.jsonl for `search-pack typing`.
import { readFileSync, writeFileSync } from "node:fs";
const [, , server, pack, table] = process.argv;
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const [W, S, E, N] = [3.2, 49.9, 8.8, 53.1]; // (well inside the pack's box)
const kinds = readFileSync(table, "utf8").trim().split("\n").flatMap((l) => l.split("\t")[1].split("|"));
const often = ["burg", "schloss", "castle", "kasteel", "chateau", "strand", "zoo", "museum", "krankenhaus", "ziekenhuis", "hopital", "kino", "bakker", "bäckerei", "supermarkt", "hafen", "kapelle", "rathaus", "schwimmbad", "bahnhof", "flughafen", "apotheke", "hotel", "school", "parkplatz"];
const get = async (base, path) => { const r = await fetch(base + path); const t = await r.text(); return r.ok ? JSON.parse(t).features : [{ failed: `${r.status} ${t.slice(0, 80)}` }]; };
const id = (f) => f && (f.failed ?? `${f.properties.osm_type}${f.properties.osm_id}`);
const km = (f, [x, y]) => { const [a, b] = f.geometry.coordinates; return Math.hypot((a - x) * 111.3 * Math.cos((y * Math.PI) / 180), (b - y) * 111.3); };
const inBox = (f) => { const [x, y] = f.geometry.coordinates; return x > 2.6 && x < 9.4 && y > 49.5 && y < 53.5; };
const say = (f, at) => (!f ? "nothing" : f.failed ?? `${f.properties.name ?? "-"} (${f.properties.osm_key}=${f.properties.osm_value}, ${km(f, at).toFixed(1)} km)`);
const asked = [], lines = [];
for (let i = 0; i < 36; i++) {
  const at = [+(W + rnd() * (E - W)).toFixed(3), +(S + rnd() * (N - S)).toFixed(3)];
  const words = [...often.map((w) => ["often", w]), ...Array.from({ length: 15 }, () => ["any", kinds[Math.floor(rnd() * kinds.length)]])];
  for (const [group, q] of words) for (const zoom of i % 3 ? [13] : [13, 8]) {
    asked.push({ group: `${group}, zoom ${zoom}`, q, at, path: `/api?${new URLSearchParams({ q, lang: "de", limit: 10, lon: at[0], lat: at[1], zoom })}` });
    if (i < 6 && zoom === 13) lines.push(JSON.stringify({ id: `kind-${lines.length}`, category: `kind ${group}`, params: { q, lang: "de", lon: `${at[0]}`, lat: `${at[1]}`, zoom: "13" } }));
  }
}
const rows = {}, unlike = [];
let next = 0;
await Promise.all([0, 1, 2].map(async () => {
  while (next < asked.length) {
    const r = asked[next++], [a, b] = await Promise.all([get(server, r.path), get(pack, r.path)]);
    const right = a.filter((f) => f.failed || inBox(f)), n = (rows[r.group] ??= { asked: 0, outside: 0, first: 0, five: 0, of: 0, failed: 0, nearer: 0 });
    n.asked++;
    if (b[0]?.failed) n.failed++;
    if (a.length && !right.length) { n.outside++; continue; }
    if (a[0] !== right[0]) { n.outside++; continue; }
    if (id(a[0]) === id(b[0])) n.first++; else { if (b[0]?.geometry && right[0]?.geometry && km(b[0], r.at) < km(right[0], r.at)) n.nearer++; unlike.push(`${r.group} "${r.q}" ${r.at}\n    server: ${a.slice(0, 3).map((f) => say(f, r.at)).join(" | ")}\n    pack:   ${b.slice(0, 3).map((f) => say(f, r.at)).join(" | ")}`); }
    const top = right.slice(0, 5), ids = new Set(b.map(id)); n.of += top.length; n.five += top.filter((f) => ids.has(id(f))).length;
  }
}));
console.log("| words | asked | first one outside of the pack | same first one | other one, nearer | failed | the server's first five that the pack has |\n|---|---|---|---|---|---|---|");
for (const [k, n] of Object.entries(rows)) console.log(`| ${k} | ${n.asked} | ${n.outside} | ${n.first} | ${n.nearer} | ${n.failed} | ${n.five} of ${n.of} |`);
console.log(unlike.slice(0, 80).map((u) => `- ${u}`).join("\n"));
writeFileSync("kinds.jsonl", `${lines.join("\n")}\n`);
