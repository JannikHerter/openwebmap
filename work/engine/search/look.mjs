// The server's and a pack's answers to holdout queries, side by side: look.mjs TOOL PACK "QUERY" … [-- LIMITS]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [tool, pack, ...rest] = process.argv.slice(2);
const cut = rest.indexOf("--"), names = cut < 0 ? rest : rest.slice(0, cut), limits = cut < 0 ? [] : rest.slice(cut + 1);
const all = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
for (const n of names) {
  const x = all.find((x) => x.params.q === n && x.expect.place), p = x.params, w = x.expect.place;
  const km = (lon, lat) => (Math.hypot((lon - p.lon) * Math.cos((p.lat * Math.PI) / 180), lat - p.lat) * 111.2).toFixed(1);
  console.log(`== ${n} (${p.lat}, ${p.lon} z${p.zoom}) wants ${w.name ?? w.street}, ${w.city}, ${km(w.lon, w.lat)} km`);
  const show = (f) => `${f.name ?? `${f.street} ${f.housenumber}`} [${f.osm_value}] ${f.city ?? ""} ${km(f.lon, f.lat)}km`;
  const r = await (await fetch(`${process.env.SERVER ?? "http://127.0.0.1:2322"}/api?${new URLSearchParams(p)}`)).json();
  console.log("  server:", r.features.slice(0, 5).map((f) => show({ ...f.properties, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] })).join(" | "));
  const q = { ...p, id: 1 };
  const a = JSON.parse(execFileSync(tool, ["answer", "--pack", pack, ...limits], { input: JSON.stringify(q) }));
  console.log("  pack:  ", (a.results ?? []).slice(0, 5).map(show).join(" | "));
}
