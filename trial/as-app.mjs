// The questions as an app asks them: always with a map. Addresses with one about 5 km and one about 150 km away.
// node as-app.mjs ANSWERS < typed.jsonl, writes set-*.jsonl; ANSWERS: of the addresses, from the pack
import { readFileSync, writeFileSync } from "node:fs";
const lines = (f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const at = new Map(lines(process.argv[2]).map((a) => [a.id, a.results?.[0]])), sets = { names: [], kinds: [], near: [], far: [] };
for (const q of lines(0)) {
  if (!q.id.startsWith("address")) { (sets[/word for a kind/.test(q.id) ? "kinds" : "names"]).push(q); continue; }
  const p = at.get(q.id); if (!p) continue;
  const with_ = (dx, dy, zoom) => ({ ...q, params: { ...q.params, lon: [(p.lon + dx).toFixed(3)], lat: [(p.lat + dy).toFixed(3)], zoom: [zoom] } });
  sets.near.push(with_(0.05, 0.03, "12")); sets.far.push(with_(1.5, 0.9, "9"));
}
for (const [k, l] of Object.entries(sets)) { writeFileSync(`set-${k}.jsonl`, l.map((q) => JSON.stringify(q)).join("\n") + "\n"); console.log(k, l.length); }
