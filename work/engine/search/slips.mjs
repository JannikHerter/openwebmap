// Made misspellings: one slip (swapped, left out, doubled, neighbouring key) in a word of 5+ letters, of the holdout's places, for apps/geocoder/eval/run.ts.
// slips.mjs OUT.jsonl EVERY SEED [W,S,E,N]   Half of them with a map. EVERY=1: each place in each of the four kinds.   PLACES=FILE: the places of another set.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [out, every, seed, box] = process.argv.slice(2), [w, s, e, n] = (box ?? "-180,-90,180,90").split(",").map(Number);
let state = Number(seed) >>> 0;
const random = (k) => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * k); };
const keys = ["qwertzuiopü", "asdfghjklöä", "yxcvbnm"], beside = (c) => { for (const r of keys) { const i = r.indexOf(c); if (i >= 0) return [r[i - 1], r[i + 1]].filter(Boolean); } return []; };
const KINDS = {
  swapped: (l, i) => (i + 1 < l.length && l[i].toLowerCase() !== l[i + 1].toLowerCase() ? [...l.slice(0, i), l[i + 1], l[i], ...l.slice(i + 2)] : null),
  left_out: (l, i) => [...l.slice(0, i), ...l.slice(i + 1)],
  doubled: (l, i) => [...l.slice(0, i + 1), l[i], ...l.slice(i + 1)],
  neighbour: (l, i) => { const b = beside(l[i].toLowerCase()); return b.length ? [...l.slice(0, i), b[random(b.length)], ...l.slice(i + 1)] : null; },
};
const slip = (q, kind) => {
  const words = [...q.matchAll(/\p{L}{5,}/gu)];
  for (let k = 0; k < 20 && words.length; k++) {
    const m = words[random(words.length)], l = [...m[0]], bad = KINDS[kind](l, random(l.length));
    if (bad && bad.join("") !== m[0]) return q.slice(0, m.index) + bad.join("") + q.slice(m.index + m[0].length);
  }
};
const seen = new Set(), lines = [];
const places = readFileSync(process.env.PLACES ?? `${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => {
  const p = x.expect?.place, key = p && `${p.osm_type}${p.osm_id}`;
  return p?.lon > w && p.lon < e && p.lat > s && p.lat < n && !seen.has(key) && seen.add(key);
});
for (const [i, x] of places.entries()) {
  if (i % Number(every)) continue;
  const p = x.expect.place, station = /railway|public_transport|aeroway/.test(p.osm_key) || p.osm_value === "bus_stop";
  const town = p.city && p.name && !p.name.includes(p.city);
  const forms = p.housenumber && p.street && !p.name ? [["address", `${p.street} ${p.housenumber}${random(2) ? "," : ""} ${random(2) ? `${p.postcode ?? ""} ` : ""}${p.city ?? ""}`.trim()]]
    : p.name ? [[station ? "station" : "name", p.name], ...(town ? [["place_town", `${p.name} ${p.city}`]] : [])] : [];
  for (const [what, q] of forms) for (const kind of Object.keys(KINDS)) {
    const typed = slip(random(2) ? q : q.toLowerCase(), kind);
    if (!typed) continue;
    const { lon, lat, zoom, location_bias_scale } = x.params, map = lon && random(2) ? { lon, lat, zoom, location_bias_scale } : {};
    lines.push(JSON.stringify({ id: `slip-${String(lines.length).padStart(5, "0")}`, category: what === "address" ? "address" : "full_name", country: x.country, path: "/api", params: { q: typed, limit: "8", lang: x.params.lang, ...map }, expect: x.expect.kind === "item" || what === "address" ? { ...x.expect } : { kind: "item", place: p }, variant: `${what}${map.lon ? " map" : ""}`, slip: kind, right: q }));
  }
}
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`${lines.length} misspelt questions of ${places.length} places`);
