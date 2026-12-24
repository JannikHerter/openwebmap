// Beginnings of addresses that start with the house number, in Luxembourg and Belgium: number-first.mjs OUT.jsonl SEED [MOST]
// The places are the houses of holdout 2 and 3. Typed as 5, 6, 7, 9, 12 and 16 letters and whole, with a map 0 to 3 km away.
// KM=2-5: that far; TOWN=regex: only in such towns; EXCEPT=FILE.jsonl: not its houses; PLACES=FILE.jsonl: another set; LETTERS=5,6,7,9
import { readFileSync, writeFileSync } from "node:fs";
const S = new URL(".", import.meta.url).pathname, [out, seed, most = 200] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const env = process.env, [near, far] = (env.KM ?? "0-3").split("-").map(Number), town = new RegExp(env.TOWN ?? ".");
const seen = new Set(env.EXCEPT ? readFileSync(env.EXCEPT, "utf8").trim().split("\n").map((l) => JSON.parse(l).expect.place).map((p) => `${p.street} ${p.housenumber} ${p.city}`) : []), lines = [], per = {};
const all = readFileSync(env.PLACES ?? `${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((x) => [random(), x]).sort((a, b) => a[0] - b[0]);
for (const [, x] of all) {
  const p = x.expect?.place, cc = x.country;
  if (!["lu", "be"].includes(cc) || !p?.housenumber || !p.street || /\D{2}/.test(p.housenumber) || p.street.includes(" - ")) continue;
  if (!town.test(p.city ?? "")) continue;
  const key = `${p.street} ${p.housenumber} ${p.city}`;
  if (seen.has(key) || (per[cc] ?? 0) >= most) continue;
  seen.add(key); per[cc] = (per[cc] ?? 0) + 1;
  const km = near + random() * (far - near), turn = random() * 2 * Math.PI, lat = p.lat + (km * Math.sin(turn)) / 111.2, lon = p.lon + (km * Math.cos(turn)) / (111.2 * Math.cos((p.lat * Math.PI) / 180));
  const whole = `${p.housenumber}${random() < 0.7 ? "," : ""} ${p.street}, ${p.city ?? ""}`;
  for (const n of env.LETTERS ? env.LETTERS.split(",").map(Number) : [5, 6, 7, 9, 12, 16, whole.length]) {
    const q = whole.slice(0, n);
    if (q.trim().length < 5 || (n < whole.length && q.length < n)) continue;
    lines.push(JSON.stringify({ id: `number-${String(lines.length).padStart(5, "0")}`, category: "address", country: cc, path: "/api", params: { q, limit: "8", lang: x.params.lang, lon: lon.toFixed(5), lat: lat.toFixed(5), zoom: "14", location_bias_scale: "0.3" }, expect: { kind: "item", place: p, address: true }, variant: n === whole.length ? "whole" : `${String(n).padStart(2)} letters`, slip: "none", right: whole }));
  }
}
writeFileSync(out, `${lines.join("\n")}\n`);
console.log(`${lines.length} questions`, per);
