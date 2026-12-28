// Wide searches for a kind of place, on the pack next to the server: node memory.mjs SERVER. Writes typed.jsonl for `search-pack typing`.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const server = process.argv[2];
const towns = { Amsterdam: [4.895, 52.37], Utrecht: [5.121, 52.091], Koeln: [6.958, 50.941], Bruxelles: [4.352, 50.847], Dortmund: [7.466, 51.514], Clervaux: [6.031, 50.055], Groningen: [6.567, 53.219] };
const get = async (path) => (await (await fetch(server + path)).json()).features ?? [];
const id = (f) => `${f.properties.osm_type}${f.properties.osm_id}`;
const lines = [];
for (const [town, [lon, lat]] of Object.entries(towns)) {
  for (const tag of ["amenity:restaurant", "amenity", "shop", "leisure:playground", "shop:supermarket"]) {
    for (const radius of [2, 10, 25, 50]) {
      const path = `/reverse?lon=${lon}&lat=${lat}&radius=${radius}&limit=50&osm_tag=${tag}`;
      const right = await get(path);
      let row;
      try {
        const out = execFileSync("bin/search-pack", ["ask", "--pack", "files/new.pack", path], { encoding: "utf8", maxBuffer: 1 << 28 }).trim().split("\n");
        const t = /memory: (\d+)/.exec(out.at(-1)), b = / bytes: (\d+)/.exec(out.at(-1)), n = /round_trips: (\d+)/.exec(out.at(-1));
        const ids = new Set(out.filter((l) => l.includes("] {")).map((l) => { const p = JSON.parse(l.slice(l.indexOf("] ") + 2)); return `${p.osm_type}${p.osm_id}`; }));
        const same = right.filter((f) => ids.has(id(f))).length;
        row = `${same}/${right.length} the same, ${(b[1] / 1000).toFixed(0)} kB, ${n[1]} round trips, ${(t[1] / 1e6).toFixed(1)} MB of memory`;
      } catch (e) { row = `FAILED ${String(e.stderr || e.message).slice(0, 300)}`; }
      console.log(`${town} ${tag} ${radius} km: ${row}`);
    }
  }
  const near = [];
  for (const [dx, dy] of [[0, 0], [0.02, 0.01], [-0.03, -0.02]]) near.push(...await get(`/reverse?lon=${lon + dx}&lat=${lat + dy}&radius=3&limit=50`));
  const p = near.map((f) => f.properties), named = p.filter((x) => x.name?.length >= 4), houses = p.filter((x) => x.street && x.housenumber && x.city);
  const add = (category, q) => q && lines.push(JSON.stringify({ id: `${category}-${lines.length}`, category, params: { q, lang: "de", lon: String(lon), lat: String(lat), zoom: "14" } }));
  for (const i of [0, 7, 19]) {
    add("full_name", named[i]?.name); add("name_city", named[i + 3] && `${named[i + 3].name} ${named[i + 3].city ?? ""}`.trim());
    const h = houses[i]; add("address", h && `${h.street} ${h.housenumber}, ${h.city}`); add("typo", h && `${h.street.slice(0, 3)}${h.street.slice(4)} ${h.housenumber} ${h.city}`);
  }
}
for (const q of ["Hauptstrasse", "Kerkstraat 15", "Rue de la Gare", "Bahnhof", "Berlin", "Sankt Martin"]) lines.push(JSON.stringify({ id: `common-${lines.length}`, category: "full_name", params: { q, lang: "de", lon: "6.0", lat: "51.0", zoom: "10" } }));
writeFileSync("typed.jsonl", `${lines.join("\n")}\n`);
