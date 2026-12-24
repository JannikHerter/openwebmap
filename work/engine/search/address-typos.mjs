// Addresses with a made typo (two letters of the longest word swapped), both engines in turn:
// address-typos.mjs URL_A URL_B. Found = the wanted house is in the first five. The first of two rounds warms up.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), urls = process.argv.slice(2, 4);
const qs = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.category === "address");
const typo = (q) => {
  const w = q.split(/[\s,]+/).filter((x) => /^\p{L}{5,}/u.test(x)).sort((a, b) => b.length - a.length)[0];
  if (!w) return null;
  const k = Math.floor(w.length / 2), bad = w.slice(0, k) + w[k + 1] + w[k] + w.slice(k + 2);
  return bad === w ? null : q.replace(w, bad);
};
const ms = [[], []], found = [0, 0], any = [0, 0];
let n = 0;
const every = Number(process.argv[4] ?? 1);
for (let round = 0; round < 2; round++) for (const [i, x] of qs.entries()) {
  if (i % every) continue;
  const q = typo(x.params.q);
  if (!q) continue;
  if (round) n++;
  const right = await (await fetch(`${urls[0]}/api?${new URLSearchParams(x.params)}`)).json();
  const id = (f) => `${f.properties.osm_type}${f.properties.osm_id} ${f.properties.housenumber ?? ""}`;
  const want = right.features[0] && id(right.features[0]);
  for (const k of (i + round) % 2 ? [0, 1] : [1, 0]) {
    const from = performance.now();
    const got = await (await fetch(`${urls[k]}/api?${new URLSearchParams({ ...x.params, q })}`)).json();
    if (!round) continue;
    ms[k].push(performance.now() - from);
    if (got.features.length) any[k]++;
    if (want && got.features.slice(0, 5).some((f) => id(f) === want)) found[k]++;
  }
}
for (const k of [0, 1]) {
  const v = ms[k].sort((a, b) => a - b), at = (p) => v[Math.floor(v.length * p)].toFixed(1);
  console.log(`${["before", "after "][k]} n ${n}  the house typed right gives, in the first five: ${((found[k] / n) * 100).toFixed(1)} %  any answer ${((any[k] / n) * 100).toFixed(1)} %  ms p50 ${at(0.5)} p95 ${at(0.95)} p99 ${at(0.99)}`);
}
