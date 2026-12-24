// Latency of two geocoders on the same queries: pairs.mjs URL_A URL_B [EVERY]
// One request at a time, both engines asked right after each other and taking turns at being first, so that whatever else
// the PC does hits both alike. The first of three rounds only warms up.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const S = dirname(fileURLToPath(import.meta.url)), [a, b, every = "4"] = process.argv.slice(2);
const all = readFileSync(`${S}/holdout23.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.path === "/api");
const qs = all.filter((x, i) => x.category === "typo" || x.category === "address" || i % Number(every) === 0);
const ms = async (url, x) => {
  const from = performance.now();
  await (await fetch(`${url}${x.path}?${new URLSearchParams(x.params)}`)).arrayBuffer();
  return performance.now() - from;
};
const out = [];
for (let round = 0; round < 3; round++) {
  for (const [i, x] of qs.entries()) {
    const first = (i + round) % 2 === 0, t = [0, 0];
    for (const k of first ? [0, 1] : [1, 0]) t[k] = await ms([a, b][k], x);
    if (round > 0) out.push([x.category, ...t]);
  }
}
const at = (v, p) => v[Math.min(v.length - 1, Math.floor(v.length * p))].toFixed(1).padStart(7);
for (const g of ["all", "address", "typo", "rest"]) {
  const list = out.filter((o) => g === "all" || o[0] === g || (g === "rest" && o[0] !== "typo" && o[0] !== "address"));
  for (const k of [1, 2]) {
    const v = list.map((o) => o[k]).sort((p, q) => p - q);
    console.log(`${g.padEnd(8)} ${["before", "after "][k - 1]} n ${v.length}  ms p50 ${at(v, 0.5)}  p95 ${at(v, 0.95)}  p99 ${at(v, 0.99)}  mean ${(v.reduce((s, x) => s + x, 0) / v.length).toFixed(1)}`);
  }
}
